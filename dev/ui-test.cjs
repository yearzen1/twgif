'use strict';

// 旧版紧凑菜单 / 新版菜单双 UI 适配测试：
//   保存 GIF 图片 + 保存视频 两项都要在新旧两套菜单里样式、图标、hover、点击行为正确
// 运行：NODE_PATH=<含 playwright-core 的 node_modules> node dev/ui-test.cjs
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { chromium } = require('playwright-core');
const SAMPLE_MP4 = require('./sample-mp4.cjs');

const root = path.resolve(__dirname, '..');
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };

function assert(cond, msg) {
  if (!cond) throw new Error('断言失败: ' + msg);
}

function gmResponse(target) {
  if (/tweet-result\?/.test(target)) {
    const json = JSON.stringify({
      mediaDetails: [{
        video_info: {
          duration_millis: 8000,
          variants: [
            { content_type: 'video/mp4', url: 'https://video.twimg.com/ext_tw_video/test/480x270/low.mp4', bitrate: 200000 },
            { content_type: 'video/mp4', url: 'https://video.twimg.com/ext_tw_video/test/1280x720/high.mp4', bitrate: 2176000 },
          ],
        },
      }],
    });
    return { status: 200, bodyBase64: Buffer.from(json).toString('base64') };
  }
  return { status: 200, bodyBase64: SAMPLE_MP4.toString('base64') };
}

function startServer() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://x');
      const urlPath = decodeURIComponent(u.pathname);
      if (urlPath === '/favicon.ico') { res.writeHead(204); res.end(); return; }
      if (urlPath === '/__gm') {
        const target = u.searchParams.get('url') || '';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(gmResponse(target)));
        return;
      }
      const file = path.join(root, urlPath);
      if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404); res.end('not found'); return;
      }
      res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

const readVisibleMenu = () => {
  const menu = Array.from(document.querySelectorAll('[role="menu"]'))
    .find(m => m.getBoundingClientRect().width > 0);
  if (!menu) return null;
  return {
    id: menu.id,
    items: Array.from(menu.querySelectorAll('[role="menuitem"]')).map(it => {
      const cs = getComputedStyle(it);
      const svg = it.querySelector('svg');
      return {
        text: (it.textContent || '').trim(),
        menu: it.getAttribute('data-twgif-menu') || '',
        cls: it.getAttribute('class') || '',
        hasSvg: !!svg,
        viewBox: svg ? svg.getAttribute('viewBox') : null,
        height: cs.height,
        padding: cs.padding,
        radius: cs.borderRadius,
        fontSize: cs.fontSize,
        fontWeight: cs.fontWeight,
        color: cs.color,
        gap: cs.gap,
      };
    }),
  };
};

const waitMenuInjected = (page, hasVideo) => page.waitForFunction((needVideo) => {
  const menu = Array.from(document.querySelectorAll('[role="menu"]'))
    .find(m => m.getBoundingClientRect().width > 0);
  if (!menu) return false;
  const texts = Array.from(menu.querySelectorAll('[role="menuitem"]')).map(i => (i.textContent || '').trim());
  return texts.includes('保存视频') && (!needVideo || texts.includes('保存 GIF 图片'));
}, hasVideo, { timeout: 8000 });

const hoverInfo = async (page, selector) => {
  const loc = page.locator(selector);
  await loc.hover();
  await page.waitForTimeout(280);
  return loc.evaluate(el => ({
    bg: getComputedStyle(el).backgroundColor,
    hl: el.hasAttribute('data-highlighted'),
    cls: el.getAttribute('class') || '',
  }));
};

const readLastCard = page => page.evaluate(() => {
  const cards = document.querySelectorAll('[data-twgif-job]');
  const t = cards[cards.length - 1];
  if (!t) return null;
  return {
    text: t.innerText.replace(/\n+/g, ' | '),
    state: t.dataset.state,
    type: t.dataset.jobType || '',
    saved: t.dataset.saved || '',
    clip: t.dataset.clipboard || '',
    formats: t.dataset.clipboardFormats || '',
  };
});

const waitCard = async (page, fragment) => {
  await page.waitForFunction((f) => {
    const cards = document.querySelectorAll('[data-twgif-job][data-state="done"], [data-twgif-job][data-state="failed"]');
    const t = cards[cards.length - 1];
    return t && t.innerText.includes(f);
  }, fragment, { timeout: 30000 });
  return readLastCard(page);
};

(async () => {
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1000, height: 800 } });
  const page = await ctx.newPage();
  page.on('pageerror', e => console.log('[pageerror]', e.message));
  page.on('console', m => { if (/twgif/.test(m.text())) console.log('[console]', m.text()); });

  await page.goto(`${base}/dev/harness.html`);
  await page.waitForFunction('window.__ready === true', null, { timeout: 15000 });
  await page.evaluate(() => {
    window.__twgif.cfg.width = 96;
    window.__twgif.cfg.fps = 8;
    window.__twgif.cfg.maxSeconds = 0.5;
    document.querySelector('#video-a').src = 'https://video.twimg.com/tweet_video/sample.mp4';
  });

  const gifBox = await page.locator('#video-a').boundingBox();
  const gx = gifBox.x + gifBox.width / 2, gy = gifBox.y + gifBox.height / 2;
  const pbox = await page.locator('#video-plain').boundingBox();
  const px = pbox.x + pbox.width / 2, py = pbox.y + pbox.height / 2;

  for (const version of ['old', 'new']) {
    const isNew = version === 'new';
    const gifMenuId = isNew ? 'x-menu-new' : 'x-menu';
    const videoMenuId = isNew ? 'x-menu-new-video' : 'x-menu-video';
    const gifNativeSel = isNew ? `#${gifMenuId} [data-native-new]:not([data-twgif-menu])` : `#${gifMenuId} [data-native]:not([data-twgif-menu])`;
    const videoNativeSel = isNew ? `#${videoMenuId} [data-native-new-video]:not([data-twgif-menu])` : `#${videoMenuId} [data-native-video]:not([data-twgif-menu])`;
    const expectHover = isNew ? 'rgba(0, 0, 0, 0.03)' : 'rgba(15, 20, 25, 0.1)';
    const expectH = isNew ? '44px' : '30px';
    const expectFont = isNew ? '15px' : '13px';
    console.log(`\n===== UI version: ${version} =====`);

    await page.evaluate((v) => { window.__uiVersion = v; document.body.classList.remove('dark'); }, version);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);

    // ---------- GIF 菜单：保存 GIF 图片 + 保存视频 ----------
    await page.mouse.click(gx, gy, { button: 'right' });
    await waitMenuInjected(page, true);
    await page.waitForTimeout(500);
    const gm = await page.evaluate(readVisibleMenu);
    console.log(`[${version}] gif menu:`, gm.items.map(i => `${i.text}[${i.menu}]`).join(' | '),
      `h=${gm.items[0].height} font=${gm.items[0].fontSize} svg=${gm.items.map(i => i.hasSvg).join(',')}`);
    assert(gm.id === gifMenuId, `[${version}] 应弹出对应 UI 的 GIF 菜单 ${gifMenuId}，实际 ${gm.id}`);
    assert(gm.items.length === 3, `[${version}] GIF 菜单应有 3 项，实际 ${gm.items.length}`);
    assert(gm.items[0].text === '复制 GIF 地址' && gm.items[1].text === '保存 GIF 图片' && gm.items[2].text === '保存视频',
      `[${version}] GIF 菜单顺序错误: ` + gm.items.map(i => i.text).join(' | '));
    assert(gm.items[1].menu === '1' && gm.items[2].menu === 'video',
      `[${version}] GIF/视频注入项 data-twgif-menu 应为 1/video`);
    assert(gm.items[0].height === expectH && gm.items[0].fontSize === expectFont,
      `[${version}] 夹具 UI 尺寸不符: ${gm.items[0].height}/${gm.items[0].fontSize}`);
    for (const [name, idx] of [['保存 GIF 图片', 1], ['保存视频', 2]]) {
      const n = gm.items[0], it = gm.items[idx];
      for (const k of ['height', 'padding', 'radius', 'fontSize', 'fontWeight', 'color', 'gap']) {
        assert(n[k] === it[k], `[${version}] ${name} ${k}(${it[k]}) 应与原生项(${n[k]})一致`);
      }
      assert(it.cls === n.cls, `[${version}] ${name} 应克隆原生项 class`);
    }
    if (isNew) {
      assert(gm.items.every(i => !i.hasSvg), '[new] 新版菜单原生项无图标时，两个注入项都不应加 SVG');
    } else {
      assert(gm.items[0].hasSvg && gm.items[1].hasSvg && gm.items[2].hasSvg, '[old] 旧版紧凑菜单原生项有图标，两个注入项也应带图标');
      assert(gm.items[1].viewBox === '0 0 24 24' && gm.items[2].viewBox === '0 0 24 24', '[old] 两个注入项应替换为 24x24 下载箭头');
    }

    // hover：原生 / 保存 GIF 图片 / 保存视频 三者背景一致
    const hNative = await hoverInfo(page, gifNativeSel);
    const hGif = await hoverInfo(page, `#${gifMenuId} [data-twgif-menu="1"]`);
    const hVid = await hoverInfo(page, `#${gifMenuId} [data-twgif-menu="video"]`);
    console.log(`[${version}] gif menu hover:`, JSON.stringify({ native: hNative.bg, gif: hGif.bg, video: hVid.bg, hl: [hGif.hl, hVid.hl] }));
    assert(hNative.bg === expectHover, `[${version}] 原生项 hover 背景应为 ${expectHover}，实际 ${hNative.bg}`);
    assert(hGif.bg === hNative.bg, `[${version}] 保存 GIF 图片 hover 背景(${hGif.bg})应与原生(${hNative.bg})一致`);
    assert(hVid.bg === hNative.bg, `[${version}] 保存视频 hover 背景(${hVid.bg})应与原生(${hNative.bg})一致`);
    assert(hGif.hl && hVid.hl, `[${version}] 两个注入项 hover 时应保留 data-highlighted 标记`);
    await page.mouse.move(5, 5);

    // 重开不重复注入
    await page.keyboard.press('Escape');
    await page.waitForTimeout(150);
    await page.mouse.click(gx, gy, { button: 'right' });
    await waitMenuInjected(page, true);
    assert((await page.evaluate(readVisibleMenu)).items.length === 3, `[${version}] GIF 菜单重开后仍应为 3 项`);
    await page.keyboard.press('Escape');
    await page.waitForTimeout(120);

    // ---------- 普通视频菜单：只注入 保存视频 ----------
    await page.mouse.click(px, py, { button: 'right' });
    await waitMenuInjected(page, false);
    await page.waitForTimeout(500);
    const vm = await page.evaluate(readVisibleMenu);
    console.log(`[${version}] plain video menu:`, vm.items.map(i => `${i.text}[${i.menu}]`).join(' | '),
      `h=${vm.items[0].height} font=${vm.items[0].fontSize} svg=${vm.items.map(i => i.hasSvg).join(',')}`);
    assert(vm.id === videoMenuId, `[${version}] 应弹出对应 UI 的普通视频菜单 ${videoMenuId}，实际 ${vm.id}`);
    const expectedLen = isNew ? 4 : 3;
    assert(vm.items.length === expectedLen, `[${version}] 普通视频菜单应有 ${expectedLen} 项，实际 ${vm.items.length}`);
    assert(vm.items[0].text === '复制视频地址' && vm.items[1].text === '保存视频' && vm.items[1].menu === 'video',
      `[${version}] 普通视频菜单应在“复制视频地址”后注入“保存视频”`);
    assert(!vm.items.some(i => i.text === '保存 GIF 图片'), `[${version}] 普通视频菜单不应出现“保存 GIF 图片”`);
    for (const k of ['height', 'padding', 'radius', 'fontSize', 'fontWeight', 'color', 'gap']) {
      assert(vm.items[0][k] === vm.items[1][k], `[${version}] 普通视频保存视频项 ${k}(${vm.items[1][k]}) 应与原生(${vm.items[0][k]})一致`);
    }
    if (isNew) {
      assert(vm.items.every(i => !i.hasSvg), '[new] 新版普通视频菜单注入项不应加 SVG');
    } else {
      assert(vm.items[0].hasSvg && vm.items[1].hasSvg && vm.items[1].viewBox === '0 0 24 24',
        '[old] 旧版普通视频菜单注入项应替换为 24x24 下载箭头');
    }
    const vhNative = await hoverInfo(page, videoNativeSel);
    const vhInj = await hoverInfo(page, `#${videoMenuId} [data-twgif-menu="video"]`);
    console.log(`[${version}] plain video menu hover:`, JSON.stringify({ native: vhNative.bg, video: vhInj.bg, hl: vhInj.hl }));
    assert(vhNative.bg === expectHover, `[${version}] 普通视频原生项 hover 背景应为 ${expectHover}，实际 ${vhNative.bg}`);
    assert(vhInj.bg === vhNative.bg, `[${version}] 普通视频保存视频项 hover 背景(${vhInj.bg})应与原生(${vhNative.bg})一致`);
    assert(vhInj.hl, `[${version}] 普通视频保存视频项 hover 时应带 data-highlighted`);
    await page.mouse.move(5, 5);

    // ---------- 点击行为 1：保存 GIF 图片（两种 UI 的注入项都应入队 GIF 任务） ----------
    await page.keyboard.press('Escape');
    await page.waitForTimeout(120);
    await page.evaluate(() => { window.__richClipCalls.length = 0; window.__clipCalls.length = 0; });
    await page.mouse.click(gx, gy, { button: 'right' });
    await waitMenuInjected(page, true);
    await page.click(`#${gifMenuId} [data-twgif-menu="1"]`);
    const gifCard = await waitCard(page, 'tctm52_2133203457381384649.gif');
    console.log(`[${version}] save-GIF click card:`, JSON.stringify(gifCard));
    assert(gifCard.type === 'gif' && gifCard.state === 'done' && gifCard.text === '已复制 tctm52_2133203457381384649.gif',
      `[${version}] 保存 GIF 图片应入队 GIF 任务并复制到剪贴板，实际: ${JSON.stringify(gifCard)}`);
    const clipAfterGif = await page.evaluate(() => window.__richClipCalls.length);
    assert(clipAfterGif === 1, `[${version}] 保存 GIF 图片应写一次剪贴板，实际 ${clipAfterGif}`);

    // ---------- 点击行为 2：GIF 菜单里的 保存视频 ----------
    await page.keyboard.press('Escape');
    await page.mouse.click(gx, gy, { button: 'right' });
    await waitMenuInjected(page, true);
    const dl1p = page.waitForEvent('download', { timeout: 30000 });
    await page.click(`#${gifMenuId} [data-twgif-menu="video"]`);
    const dl1 = await dl1p;
    const out1 = path.join(os.tmpdir(), `twgif-ui-${version}-gif-video.mp4`);
    await dl1.saveAs(out1);
    const vCard1 = await waitCard(page, 'tctm52_2133203457381384649.mp4');
    console.log(`[${version}] GIF menu save-video:`, dl1.suggestedFilename(), fs.statSync(out1).size, 'bytes', JSON.stringify(vCard1));
    assert(dl1.suggestedFilename() === 'tctm52_2133203457381384649.mp4', `[${version}] GIF 菜单保存视频文件名应为 .mp4`);
    assert(fs.readFileSync(out1).equals(SAMPLE_MP4), `[${version}] GIF 菜单保存视频内容应与源 mp4 一致`);
    assert(vCard1.type === 'video' && vCard1.state === 'done' && vCard1.text === '已保存 tctm52_2133203457381384649.mp4',
      `[${version}] GIF 菜单保存视频任务状态应正确`);
    const clipAfterVid = await page.evaluate(() => window.__richClipCalls.length);
    assert(clipAfterVid === 1, `[${version}] 保存视频不应再写剪贴板，实际累计 ${clipAfterVid}`);
    fs.unlinkSync(out1);

    // ---------- 点击行为 3：普通视频菜单里的 保存视频（走 tweet-result 最高码率） ----------
    await page.keyboard.press('Escape');
    await page.evaluate(() => { window.__twgif.clearCaches(); window.__gmUrls = []; });
    await page.mouse.click(px, py, { button: 'right' });
    await waitMenuInjected(page, false);
    await page.click(`#${videoMenuId} [data-twgif-menu="video"]`);
    await page.waitForSelector('[data-twgif-quality-picker] [data-twgif-quality="0"]', { state: 'visible', timeout: 3000 });
    const dl2p = page.waitForEvent('download', { timeout: 30000 });
    await page.click('[data-twgif-quality="0"]');
    const dl2 = await dl2p;
    const out2 = path.join(os.tmpdir(), `twgif-ui-${version}-plain-video.mp4`);
    await dl2.saveAs(out2);
    const vCard2 = await waitCard(page, 'plainuser_4444444444444444444.mp4');
    console.log(`[${version}] plain video save-video:`, dl2.suggestedFilename(), fs.statSync(out2).size, 'bytes', JSON.stringify(vCard2));
    assert(dl2.suggestedFilename() === 'plainuser_4444444444444444444.mp4', `[${version}] 普通视频保存视频文件名应为 作者_ID.mp4`);
    assert(fs.readFileSync(out2).equals(SAMPLE_MP4), `[${version}] 普通视频保存内容应与源 mp4 一致`);
    const gmUrls = await page.evaluate(() => window.__gmUrls.slice());
    assert(gmUrls.length === 2 && /tweet-result\?/.test(gmUrls[0]) && gmUrls[1].endsWith('/high.mp4'),
      `[${version}] 普通视频保存应走 tweet-result 并选最高码率 mp4，实际: ${JSON.stringify(gmUrls)}`);
    assert(vCard2.type === 'video' && vCard2.state === 'done' && vCard2.text === '已保存 plainuser_4444444444444444444.mp4',
      `[${version}] 普通视频保存视频任务状态应正确`);
    fs.unlinkSync(out2);

    // ---------- 新版深色主题 hover 也跟随原生（背景随主题变化） ----------
    if (isNew) {
      await page.keyboard.press('Escape');
      await page.evaluate(() => document.body.classList.add('dark'));
      await page.waitForTimeout(150);
      await page.mouse.click(gx, gy, { button: 'right' });
      await waitMenuInjected(page, true);
      await page.waitForTimeout(500);
      const dNative = await hoverInfo(page, gifNativeSel);
      const dVid = await hoverInfo(page, `#${gifMenuId} [data-twgif-menu="video"]`);
      console.log('[new dark] hover:', JSON.stringify({ native: dNative.bg, video: dVid.bg }));
      assert(dNative.bg === 'rgba(255, 255, 255, 0.03)', '[new dark] 原生项 hover 背景应为 rgba(255, 255, 255, 0.03)，实际 ' + dNative.bg);
      assert(dVid.bg === dNative.bg, '[new dark] 保存视频项 hover 背景应跟随深色主题原生项');
      await page.mouse.move(5, 5);
      await page.keyboard.press('Escape');
      await page.evaluate(() => document.body.classList.remove('dark'));
    }
  }

  await browser.close();
  server.close();
  console.log('\nui-test: all passed');
})().catch(err => {
  console.error(err);
  process.exit(1);
});
