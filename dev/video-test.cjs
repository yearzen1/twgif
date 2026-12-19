'use strict';

// “保存视频”功能测试：普通视频菜单兜底注入 + 直接下载 mp4（不转码、不碰剪贴板）
// 运行：NODE_PATH=<含 playwright-core 的 node_modules> node dev/video-test.cjs
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { chromium } = require('playwright-core');

const root = path.resolve(__dirname, '..');
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
const SAMPLE_MP4 = Buffer.from(
  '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',
  'base64'
);

function assert(cond, msg) {
  if (!cond) throw new Error('断言失败: ' + msg);
}

// 模拟 GM_xmlhttpRequest：tweet-result 返回 JSON；普通视频 URL 返回本地 mp4 字节
function gmResponse(target) {
  if (/__hls__/.test(target)) return { status: 404, bodyBase64: '' };
  if (/tweet-result\?/.test(target)) {
    const id = (target.match(/[?&]id=([^&]+)/) || [])[1] || '';
    const variants = id === '777'
      ? [{ content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/hls/only.m3u8' }]
      : [
          { content_type: 'video/mp4', url: 'https://video.twimg.com/ext_tw_video/test/low.mp4', bitrate: 200 },
          { content_type: 'video/mp4', url: 'https://video.twimg.com/ext_tw_video/test/high.mp4', bitrate: 2176 },
        ];
    const json = JSON.stringify({ mediaDetails: [{ video_info: { variants } }] });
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
      return {
        text: (it.textContent || '').trim(),
        menu: it.getAttribute('data-twgif-menu') || '',
        hasSvg: !!it.querySelector('svg'),
        cls: it.getAttribute('class') || '',
        height: cs.height,
        padding: cs.padding,
        fontSize: cs.fontSize,
        fontWeight: cs.fontWeight,
        color: cs.color,
        bg: cs.backgroundColor,
        highlighted: it.hasAttribute('data-highlighted'),
      };
    }),
  };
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
    mode: t.dataset.mode || '',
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
  const downloads = [];
  page.on('download', d => downloads.push(d));

  await page.goto(`${base}/dev/harness.html`);
  await page.waitForFunction('window.__ready === true', null, { timeout: 15000 });

  // 1) 普通视频菜单：没有“复制 GIF 地址”，仍注入“保存视频”；只注入一项，不加额外图标
  const pbox = await page.locator('#video-plain').boundingBox();
  const px = pbox.x + pbox.width / 2, py = pbox.y + pbox.height / 2;
  await page.mouse.click(px, py, { button: 'right' });
  await page.waitForTimeout(500);
  const vmenu = await page.evaluate(readVisibleMenu);
  console.log('plain video menu:', JSON.stringify(vmenu, null, 2));
  assert(vmenu && vmenu.id === 'x-menu-video', '普通视频应弹出普通视频菜单');
  assert(vmenu.items.length === 3, '普通视频菜单应为 3 项（复制视频地址 + 保存视频 + 复制当前时间的链接），实际: ' + vmenu.items.length);
  assert(vmenu.items[0].text === '复制视频地址', '第一项应为原生“复制视频地址”');
  assert(vmenu.items[1].text === '保存视频' && vmenu.items[1].menu === 'video', '第二项应为注入的“保存视频”（data-twgif-menu=video）');
  assert(vmenu.items[2].text === '复制当前时间的链接', '第三项应为原生的“复制当前时间的链接”');
  assert(!vmenu.items.some(i => i.text === '保存 GIF 图片'), '普通视频菜单不应出现“保存 GIF 图片”');
  assert(vmenu.items[1].hasSvg === false, '原生项无图标时，保存视频项不应额外插入 SVG');
  assert(vmenu.items[1].cls === vmenu.items[0].cls, '保存视频项应克隆原生项 class');
  for (const k of ['height', 'padding', 'fontSize', 'fontWeight', 'color']) {
    assert(vmenu.items[0][k] === vmenu.items[1][k], `保存视频项 ${k} 应与原生项一致，实际 ${vmenu.items[1][k]} vs ${vmenu.items[0][k]}`);
  }

  // hover 高亮：原生项由 harness 加 data-highlighted，注入项由脚本加
  await page.hover('#x-menu-video [data-native-video="1"]');
  const nBg = await page.evaluate(() => getComputedStyle(document.querySelector('#x-menu-video [data-native-video="1"]')).backgroundColor);
  await page.hover('#x-menu-video [data-twgif-menu="video"]');
  const vBg = await page.evaluate(() => ({
    bg: getComputedStyle(document.querySelector('#x-menu-video [data-twgif-menu="video"]')).backgroundColor,
    hl: document.querySelector('#x-menu-video [data-twgif-menu="video"]').hasAttribute('data-highlighted'),
  }));
  console.log('plain menu hover: native=' + nBg + ' video=' + JSON.stringify(vBg));
  assert(vBg.hl && vBg.bg === nBg && nBg !== 'rgba(0, 0, 0, 0)', '保存视频项 hover 高亮应与原生项一致');

  // 重开不重复注入
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
  await page.mouse.click(px, py, { button: 'right' });
  await page.waitForTimeout(500);
  assert((await page.evaluate(readVisibleMenu)).items.length === 3, '普通视频菜单重开后仍应为 3 项，不重复注入');

  // 原生文案不认识时：兜底克隆第一个原生项
  await page.keyboard.press('Escape');
  await page.waitForTimeout(120);
  await page.evaluate(() => { document.querySelector('#x-menu-video [data-native-video] .lbl').textContent = '复制链接到帖子'; });
  await page.mouse.click(px, py, { button: 'right' });
  await page.waitForTimeout(500);
  const fbMenu = await page.evaluate(readVisibleMenu);
  console.log('fallback menu:', fbMenu.items.map(i => i.text).join(' | '));
  assert(fbMenu.items.length === 3 && fbMenu.items[0].text === '复制链接到帖子' && fbMenu.items[1].text === '保存视频',
    '未知原生文案时应兜底克隆第一个原生项并注入保存视频，实际: ' + fbMenu.items.map(i => i.text).join(' | '));
  await page.evaluate(() => { document.querySelector('#x-menu-video [data-native-video] .lbl').textContent = '复制视频地址'; });

  // 2) 点击普通视频的“保存视频”：API 解析最高码率 mp4 → 下载 作者_ID.mp4；不转码、不碰剪贴板
  await page.keyboard.press('Escape');
  await page.waitForTimeout(120);
  await page.evaluate(() => { window.__gmUrls = []; });
  await page.mouse.click(px, py, { button: 'right' });
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    window.__toastLog = [];
    clearInterval(window.__toastRec);
    window.__toastRec = setInterval(() => {
      const cards = document.querySelectorAll('[data-twgif-job]');
      const t = cards[cards.length - 1];
      if (t && getComputedStyle(t).display !== 'none') {
        const label = (t.querySelector('span') || {}).textContent || '';
        if (label && window.__toastLog[window.__toastLog.length - 1] !== label) window.__toastLog.push(label);
      }
    }, 20);
  });
  const dl1p = page.waitForEvent('download', { timeout: 30000 });
  await page.click('#x-menu-video [data-twgif-menu="video"]');
  const dl1 = await dl1p;
  const out1 = path.join(os.tmpdir(), 'twgif-video-plain.mp4');
  await dl1.saveAs(out1);
  const card1 = await waitCard(page, 'plainuser_4444444444444444444.mp4');
  console.log('plain video download:', dl1.suggestedFilename(), fs.statSync(out1).size, 'bytes | card:', JSON.stringify(card1));
  assert(dl1.suggestedFilename() === 'plainuser_4444444444444444444.mp4', '普通视频下载名应为 作者_推文ID.mp4，实际: ' + dl1.suggestedFilename());
  assert(fs.readFileSync(out1).equals(SAMPLE_MP4), '下载的 mp4 应与源视频逐字节一致（未转码）');
  assert(card1.type === 'video' && card1.state === 'done' && card1.saved === 'saved' &&
    card1.clip === 'off' && card1.formats === 'none' && card1.mode === 'hidden',
    '视频任务卡状态应正确: ' + JSON.stringify(card1));
  assert(card1.text === '已保存 plainuser_4444444444444444444.mp4', '视频完成 toast 文案应为已保存 mp4，实际: ' + card1.text);
  const gm1 = await page.evaluate(() => window.__gmUrls.slice());
  console.log('plain video GM urls:', JSON.stringify(gm1));
  assert(gm1.length === 2 && /tweet-result\?/.test(gm1[0]) && gm1[1] === 'https://video.twimg.com/ext_tw_video/test/high.mp4',
    '普通视频应走 tweet-result 并选择最高码率 mp4，实际: ' + JSON.stringify(gm1));
  const clip1 = await page.evaluate(() => ({ rich: window.__richClipCalls.length, gm: window.__clipCalls.length, log: window.__toastLog.slice(), save: window.__twgif.isSaveFileEnabled() }));
  console.log('plain video clipboard/toast log:', JSON.stringify(clip1));
  assert(clip1.rich === 0 && clip1.gm === 0, '保存视频不应调用任何剪贴板 API');
  assert(clip1.save === false, '视频保存不受 GIF 保存文件开关影响（关闭时也直接下载）');
  assert(!clip1.log.some(l => /取色|生成 GIF/.test(l)), '视频任务不应出现 GIF 取色/编码阶段: ' + clip1.log.join(' | '));
  assert(clip1.log.some(l => /正在下载视频/.test(l)), '视频任务应显示正在下载视频进度');
  await page.evaluate(() => clearInterval(window.__toastRec));
  fs.unlinkSync(out1);

  // 3) GIF 推文菜单：原生 + 保存 GIF 图片 + 保存视频；保存视频直接下载源 mp4（直链，跳过 API）
  await page.evaluate(() => { document.querySelector('#video-a').src = 'https://video.twimg.com/tweet_video/sample.mp4'; window.__gmUrls = []; });
  const abox = await page.locator('#video-a').boundingBox();
  await page.mouse.click(abox.x + abox.width / 2, abox.y + abox.height / 2, { button: 'right' });
  await page.waitForTimeout(500);
  const gmenu = await page.evaluate(readVisibleMenu);
  console.log('gif menu:', gmenu.items.map(i => i.text + '[' + i.menu + ']').join(' | '));
  assert(gmenu.id === 'x-menu' && gmenu.items.length === 3, 'GIF 菜单应为 3 项');
  assert(gmenu.items[0].text === '复制 GIF 地址' && gmenu.items[1].text === '保存 GIF 图片' && gmenu.items[2].text === '保存视频',
    'GIF 菜单顺序应为 原生 → 保存 GIF 图片 → 保存视频');
  const dl2p = page.waitForEvent('download', { timeout: 30000 });
  await page.click('#x-menu [data-twgif-menu="video"]');
  const dl2 = await dl2p;
  const out2 = path.join(os.tmpdir(), 'twgif-video-gif.mp4');
  await dl2.saveAs(out2);
  const card2 = await waitCard(page, 'tctm52_2133203457381384649.mp4');
  console.log('gif tweet video download:', dl2.suggestedFilename(), fs.statSync(out2).size, 'bytes | card:', JSON.stringify(card2));
  assert(dl2.suggestedFilename() === 'tctm52_2133203457381384649.mp4', 'GIF 推文保存视频文件名应为 .mp4');
  assert(fs.readFileSync(out2).equals(SAMPLE_MP4), 'GIF 推文保存的源 mp4 应与直链逐字节一致');
  const gm2 = await page.evaluate(() => window.__gmUrls.slice());
  console.log('gif tweet video GM urls:', JSON.stringify(gm2));
  assert(gm2.length === 1 && gm2[0] === 'https://video.twimg.com/tweet_video/sample.mp4',
    '有 DOM 直链时应直接下载 mp4、不请求 tweet-result，实际: ' + JSON.stringify(gm2));
  assert(card2.type === 'video' && card2.state === 'done' && card2.text === '已保存 tctm52_2133203457381384649.mp4', 'GIF 推文视频完成状态应正确');
  const clip2 = await page.evaluate(() => ({ rich: window.__richClipCalls.length, gm: window.__clipCalls.length }));
  assert(clip2.rich === 0 && clip2.gm === 0, 'GIF 推文保存视频也不应写剪贴板');
  fs.unlinkSync(out2);

  // 4) 仅 HLS 变体：提示失败、不产生下载
  const before4 = downloads.length;
  await page.evaluate(() => { window.__gmUrls = []; window.__twgif.runVideoJob({ id: '777', author: 'hlsuser', videoURL: null }); });
  const card4 = await waitCard(page, '保存失败');
  console.log('hls-only card:', JSON.stringify(card4));
  assert(card4.type === 'video' && card4.state === 'failed', 'HLS-only 视频任务应标记 failed');
  assert(card4.text === '保存失败：这条推文没有视频/GIF', 'HLS-only 失败文案应正确，实际: ' + card4.text);
  await page.waitForTimeout(200);
  assert(downloads.length === before4, 'HLS-only 失败时不应触发下载');

  // 5) 超过 maxMB 上限：保存失败、不产生下载
  await page.evaluate(() => { window.__twgif.cfg.maxMB = 0.001; window.__gmUrls = []; window.__twgif.runVideoJob({ id: '888', author: 'biguser', videoURL: 'https://video.twimg.com/tweet_video/sample.mp4' }); });
  const card5 = await waitCard(page, '视频超过');
  console.log('too-big card:', JSON.stringify(card5));
  assert(card5.type === 'video' && card5.state === 'failed' && /^保存失败：视频超过 .*MB 限制$/.test(card5.text),
    '超限视频任务应保存失败并提示体积限制，实际: ' + card5.text);
  await page.waitForTimeout(200);
  assert(downloads.length === before4, '超限失败时不应触发下载');

  await browser.close();
  server.close();
  console.log('video-test: all passed');
})().catch(err => {
  console.error(err);
  process.exit(1);
});
