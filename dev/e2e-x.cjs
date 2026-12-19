'use strict';

// 在真实 x.com 页面上注入脚本：右键 GIF → 菜单多出“保存 GIF 图片”（样式对齐原生项）→ 点击下载 GIF
process.on('uncaughtException', err => {
  const s = String(err);
  if (s.includes('TargetClosedError') || s.includes('Target page, context or browser has been closed')) {
    process.exit(0);
  }
  console.error(err);
  process.exit(1);
});

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { chromium } = require('playwright-core');
const { parseGif } = require('./gif-info.cjs');

const TEST_PROXY = process.env.TWGIF_TEST_PROXY || 'http://127.0.0.1:10808';
const TWEET_URL = process.argv[2] || 'https://x.com/tctm52/status/2133203457381384649';
const root = path.resolve(__dirname, '..');

function assert(cond, msg) {
  if (!cond) throw new Error('断言失败: ' + msg);
}

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function gmFetch(target) {
  return new Promise(resolve => {
    const args = ['-sS', '-L', '--max-time', '170', '-x', TEST_PROXY, '-A', 'Mozilla/5.0'];
    if (/^https:\/\/cdn\.syndication\.twimg\.com\//.test(target)) {
      args.push('-H', 'Origin: https://platform.twitter.com');
    }
    args.push('-w', '\n%{http_code}', target);
    execFile('curl.exe', args, { encoding: 'buffer', maxBuffer: 300 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        resolve({ error: String(err.message || err) + ' ' + (stderr ? String(stderr) : '') });
        return;
      }
      const idx = stdout.lastIndexOf(0x0a);
      const status = parseInt(stdout.slice(idx + 1).toString('latin1').trim(), 10) || 0;
      const body = idx >= 0 ? stdout.slice(0, idx) : stdout;
      resolve({ status, bodyBase64: body.toString('base64') });
    });
  });
}

// 页面内读取可见菜单项及关键计算样式
function readXMenu() {
  const menus = Array.from(document.querySelectorAll('[role="menu"]'))
    .filter(m => m.getBoundingClientRect().width > 0);
  if (!menus.length) return null;
  const menu = menus[menus.length - 1];
  const cs = getComputedStyle(menu);
  const rect = menu.getBoundingClientRect();
  const items = Array.from(menu.querySelectorAll('[role="menuitem"]')).map(it => {
    const s = getComputedStyle(it);
    const svg = it.querySelector('svg');
    const sr = svg ? svg.getBoundingClientRect() : { width: 0, height: 0 };
    return {
      text: (it.textContent || '').trim(),
      injected: it.getAttribute('data-twgif-menu') === '1',
      native: it.getAttribute('data-native') === '1',
      cls: it.getAttribute('class') || '',
      height: s.height,
      width: s.width,
      padding: s.padding,
      radius: s.borderRadius,
      fontSize: s.fontSize,
      fontWeight: s.fontWeight,
      lineHeight: s.lineHeight,
      color: s.color,
      background: s.backgroundColor,
      gap: s.gap,
      margin: s.margin,
      iconW: sr.width,
      iconH: sr.height,
      iconViewBox: svg ? svg.getAttribute('viewBox') : null,
      highlighted: it.hasAttribute('data-highlighted'),
    };
  });
  return {
    rect: { x: rect.x, y: rect.y, w: rect.width, h: rect.height },
    style: { bg: cs.backgroundColor, color: cs.color, radius: cs.borderRadius, border: cs.borderColor },
    items,
  };
}

const readToast = (page, sel = '#twgif-toast') => page.evaluate((selector) => {
  const list = document.querySelectorAll(selector);
  const t = list[list.length - 1];
  if (!t) return null;
  const track = t.querySelector('[role="progressbar"]');
  const fill = track ? track.firstElementChild : null;
  const spans = t.querySelectorAll('span');
  const tr = track ? track.getBoundingClientRect() : { width: 0 };
  const fr = fill ? fill.getBoundingClientRect() : { width: 0 };
  return {
    display: getComputedStyle(t).display,
    mode: t.dataset.mode,
    label: spans[0] ? spans[0].textContent : '',
    pct: spans[1] ? spans[1].textContent : '',
    val: track ? track.getAttribute('aria-valuenow') : null,
    trackDisplay: track ? getComputedStyle(track).display : '',
    ratio: tr.width ? +(fr.width / tr.width).toFixed(3) : null,
    anims: fill ? fill.getAnimations().length : 0,
    bg: getComputedStyle(t).backgroundColor,
    fg: getComputedStyle(t).color,
    trackBg: track ? getComputedStyle(track).backgroundColor : '',
    fillBg: fill ? getComputedStyle(fill).backgroundColor : '',
    text: t.innerText.replace(/\n+/g, ' | '),
  };
}, sel);

async function rightClickVideoAt(page, index) {
  const video = page.locator('video').nth(index);
  await video.scrollIntoViewIfNeeded();
  await page.waitForTimeout(700);
  const box = await video.boundingBox();
  assert(box && box.width > 50, `video[${index}] 不可见`);
  const vx = box.x + box.width / 2;
  const vy = box.y + box.height / 2;
  await page.mouse.move(vx, vy);
  await page.waitForTimeout(200);
  await page.mouse.click(vx, vy, { button: 'right' });
  return box;
}

// x.com 的右键菜单是延迟水合的，偶尔第一次右键还没挂上监听；重试直到注入项出现
async function rightClickGifAndWait(page, index, label) {
  for (let attempt = 1; attempt <= 5; attempt++) {
    await rightClickVideoAt(page, index);
    for (let k = 0; k < 12; k++) {
      await page.waitForTimeout(150);
      const state = await page.evaluate(() => {
        const vis = Array.from(document.querySelectorAll('[role="menu"]'))
          .filter(m => m.getBoundingClientRect().width > 0);
        return {
          injected: document.querySelectorAll('[data-twgif-menu="1"]').length,
          menus: vis.map(m => (m.innerText || '').replace(/\n/g, ' | ').slice(0, 80)),
        };
      });
      if (state.injected > 0) {
        await page.waitForTimeout(250);
        return { attempt, state };
      }
      if (k === 11) console.log(`[${label}] attempt ${attempt}: menu state`, JSON.stringify(state));
    }
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
  }
  throw new Error(`[${label}] 右键后始终没有出现注入菜单项`);
}

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const ctx = await browser.newContext({
    locale: 'zh-CN',
    viewport: { width: 1280, height: 900 },
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
    acceptDownloads: true,
  });

  await ctx.exposeBinding('__gmFetch', (source, target) => gmFetch(target));

  await ctx.addInitScript(() => {
    window.__TWGIF_TEST__ = true;
    window.__twgifDisablePageFetch = true; // 本文件用 GM mock 观察请求，禁用页面 fetch 优先路径
    const store = {};
    store['twgif.save'] = { enabled: true }; // 本文件验证下载路径，预置保存开启
    window.GM_getValue = (k, d) => (k in store ? store[k] : d);
    window.GM_setValue = (k, v) => { store[k] = v; };
    window.GM_registerMenuCommand = () => {};
    window.__clipCalls = [];
    window.GM_setClipboard = (data, info) => { window.__clipCalls.push({ data, info }); };
    window.__richClipCalls = [];
    window.__richClipShouldReject = false;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        write: async items => {
          if (window.__richClipShouldReject) throw new Error('rich clipboard denied');
          const item = items[0];
          const types = Array.from(item.types || []);
          const data = {};
          const mimes = {};
          for (const t of types) {
            const blob = await item.getType(t);
            mimes[t] = blob.type;
            data[t] = await blob.text();
          }
          window.__richClipCalls.push({ types, data, mimes });
        },
      },
    });
    window.__gmUrls = [];
    window.GM_xmlhttpRequest = function (o) {
      window.__gmUrls.push(o.url);
      window.__gmFetch(o.url).then(env => {
        if (env.error) { if (o.onerror) o.onerror(new Error(env.error)); return; }
        const bin = atob(env.bodyBase64 || '');
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        let response = bytes.buffer;
        if (o.responseType === 'json') response = JSON.parse(new TextDecoder().decode(bytes));
        if (o.onprogress) o.onprogress({ loaded: bytes.length, total: bytes.length });
        if (o.onload) o.onload({ status: env.status, statusText: String(env.status), response, responseText: '' });
      }).catch(err => { if (o.onerror) o.onerror(err); });
    };
  });

  let page = null;
  let navigated = false;
  for (let a = 0; a < 6 && !navigated; a++) {
    if (page) await page.close().catch(() => {});
    page = await ctx.newPage();
    page.on('console', m => {
      const t = m.text();
      if (!/Failed to load resource/.test(t) && !/preloaded using link preload/.test(t)) console.log('[console]', t);
    });
    page.on('pageerror', e => console.log('[pageerror]', e.message));
    try {
      await page.goto(TWEET_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForSelector('video', { state: 'attached', timeout: 40000 });
      let videoVisible = false;
      for (let k = 0; k < 60 && !videoVisible; k++) {
        await page.waitForTimeout(300);
        videoVisible = await page.evaluate(() => {
          const v = document.querySelector('video');
          if (!v) return false;
          const r = v.getBoundingClientRect();
          return r.width > 100 && r.height > 100;
        });
      }
      assert(videoVisible, 'video 未渲染出可见尺寸');
      navigated = true;
    } catch (e) {
      console.log('nav attempt', a, String(e.message || e).slice(0, 90));
      await page.waitForTimeout(1200).catch(() => {});
    }
  }
  assert(navigated, '打开 x.com 失败（代理超时或页面未渲染视频）');
  console.log('goto ok, attempts:', navigated);
  await page.waitForTimeout(5000);
  console.log('title:', await page.title());

  const code = fs.readFileSync(path.join(root, 'twgif.user.js'), 'utf8');
  await page.evaluate(code);
  await page.waitForTimeout(500);

  // 0) 旧的工具栏按钮不应存在
  const toolbarBtns = await page.locator('.twgif-btn').count();
  console.log('toolbar buttons:', toolbarBtns);
  assert(toolbarBtns === 0, '不应再有工具栏 GIF 按钮');

  // 1) 右键非 GIF 区域（推文文字）不应出现注入项
  const articleBox = await page.locator('article').first().boundingBox();
  if (articleBox) {
    await page.mouse.click(articleBox.x + 40, articleBox.y + 12, { button: 'right' });
    await page.waitForTimeout(500);
    const stray = await page.evaluate(() => document.querySelectorAll('[data-twgif-menu="1"]').length);
    console.log('injected items after right-click on text:', stray);
    assert(stray === 0, '右键普通文字不应注入菜单项');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
  }

  // 2) 右键主推文 GIF
  const rc1 = await rightClickGifAndWait(page, 0, 'main');
  console.log('right-click ok, attempts:', rc1.attempt, 'menus:', JSON.stringify(rc1.state.menus));

  const menu = await page.evaluate(readXMenu);
  console.log('menu:', JSON.stringify(menu, null, 2));

  assert(menu && menu.visible !== false, '右键 GIF 应弹出 X 菜单');
  const texts = menu.items.map(i => i.text);
  assert(texts[0] === '复制 GIF 地址', '第一项应为原生“复制 GIF 地址”，实际: ' + texts.join(' | '));
  assert(texts[1] === '保存 GIF 图片', '第二项应为注入的“保存 GIF 图片”，实际: ' + texts.join(' | '));
  assert(texts[2] === '保存视频', '第三项应为注入的“保存视频”，实际: ' + texts.join(' | '));
  assert(menu.items[1].injected, 'GIF 注入项应有 data-twgif-menu=1');
  assert(menu.items[2].injected === false, '保存视频项使用自己的 data-twgif-menu=video');
  assert((await page.evaluate(() => document.querySelector('[data-twgif-menu="video"]').getAttribute('data-twgif-menu'))) === 'video',
    '保存视频项应带 data-twgif-menu=video');
  assert(menu.items[1].iconViewBox === null && menu.items[2].iconViewBox === null,
    '真实 X 原生项无图标时，注入项也不应额外加图标（保持与原生一致）');

  const n = menu.items[0], inj = menu.items[1], vid = menu.items[2];
  const sameKeys = ['height', 'padding', 'radius', 'fontSize', 'fontWeight', 'lineHeight', 'color', 'gap', 'margin', 'iconW', 'iconH'];
  const diffs = sameKeys.filter(k => n[k] !== inj[k]);
  const diffsV = sameKeys.filter(k => n[k] !== vid[k]);
  console.log('style diffs native vs injected:', JSON.stringify(diffs.map(k => ({ k, native: n[k], injected: inj[k] }))));
  console.log('style diffs native vs video item:', JSON.stringify(diffsV.map(k => ({ k, native: n[k], video: vid[k] }))));
  console.log('class identical:', n.cls === inj.cls, n.cls === vid.cls);
  assert(diffs.length === 0, 'GIF 注入项计算样式应与原生项一致: ' + diffs.join(','));
  assert(diffsV.length === 0, '保存视频项计算样式应与原生项一致: ' + diffsV.join(','));

  // 3) hover 高亮与原生一致
  const nativeLoc = page.locator('[role="menuitem"]', { hasText: '复制 GIF 地址' }).first();
  await nativeLoc.hover();
  await page.waitForTimeout(350); // 等 transition-[background-color] duration-100 结束
  const nativeHover = await nativeLoc.evaluate(el => ({ bg: getComputedStyle(el).backgroundColor, hl: el.hasAttribute('data-highlighted') }));
  const injLoc = page.locator('[data-twgif-menu="1"]');
  await injLoc.hover();
  await page.waitForTimeout(350);
  const injHover = await injLoc.evaluate(el => ({ bg: getComputedStyle(el).backgroundColor, hl: el.hasAttribute('data-highlighted') }));
  const vidLoc = page.locator('[data-twgif-menu="video"]');
  await vidLoc.hover();
  await page.waitForTimeout(350);
  const vidHover = await vidLoc.evaluate(el => ({ bg: getComputedStyle(el).backgroundColor, hl: el.hasAttribute('data-highlighted') }));
  console.log('hover native:', JSON.stringify(nativeHover), 'injected:', JSON.stringify(injHover), 'video:', JSON.stringify(vidHover));
  assert(injHover.hl && vidHover.hl && nativeHover.hl, 'hover 时三项都应有 data-highlighted');
  assert(injHover.bg === nativeHover.bg && vidHover.bg === nativeHover.bg, 'hover 背景应与原生一致');
  assert(nativeHover.bg !== 'rgba(0, 0, 0, 0)', 'hover 应有可见高亮');

  // 截图：菜单自身 + 周边留白
  const mrect = menu.rect;
  const clip = {
    x: Math.max(0, Math.floor(mrect.x - 30)),
    y: Math.max(0, Math.floor(mrect.y - 30)),
    width: Math.min(1280, Math.ceil(mrect.w + 60)),
    height: Math.min(900, Math.ceil(mrect.h + 60)),
  };
  const shot = path.join(root, 'dev', 'menu.png');
  await page.screenshot({ path: shot, clip });
  console.log('screenshot saved:', shot, JSON.stringify(clip));

  // 4) Escape 关菜单 → 重新右键，仍只有 3 项（不重复注入）
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  const afterEsc = await page.evaluate(readXMenu);
  assert(afterEsc === null, 'Escape 后 X 菜单应关闭');
  console.log('menu closed by Escape: true');

  const rc2 = await rightClickGifAndWait(page, 0, 'reopen');
  console.log('re-open right-click ok, attempts:', rc2.attempt);
  const menu2 = await page.evaluate(readXMenu);
  console.log('re-open texts:', menu2.items.map(i => i.text).join(' | '));
  assert(menu2.items.length === 3, '重新右键后仍应只有 3 项');

  const lastCtx = await page.evaluate(() => {
    const c = window.__twgif && window.__twgif.lastCtx;
    return c ? { id: c.id, author: c.author, videoURL: c.videoURL || null } : null;
  });
  console.log('lastCtx after right-click:', JSON.stringify(lastCtx));
  assert(lastCtx && lastCtx.id === '2133203457381384649', '右键后应记录推文 ID');
  const directVideo = lastCtx.videoURL;

  // 5) 点击注入项 → 菜单关闭 + 带进度条的 toast + 下载
  await page.evaluate(() => {
    window.__toastLog = [];
    window.__toastRec = setInterval(() => {
      const cards = document.querySelectorAll('[data-twgif-job]');
      const t = cards[cards.length - 1];
      if (!t || getComputedStyle(t).display === 'none') return;
      const track = t.querySelector('[role="progressbar"]');
      const fill = track.firstElementChild;
      const spans = t.querySelectorAll('span');
      const tr = track.getBoundingClientRect();
      const fr = fill.getBoundingClientRect();
      const rec = {
        mode: t.dataset.mode,
        label: spans[0] ? spans[0].textContent : '',
        pct: spans[1] ? spans[1].textContent : '',
        val: track.getAttribute('aria-valuenow'),
        trackDisplay: getComputedStyle(track).display,
        ratio: tr.width ? +(fr.width / tr.width).toFixed(3) : null,
        anims: fill.getAnimations().length,
        bg: getComputedStyle(t).backgroundColor,
        fg: getComputedStyle(t).color,
      };
      const last = window.__toastLog[window.__toastLog.length - 1];
      if (!last || JSON.stringify(last) !== JSON.stringify(rec)) window.__toastLog.push(rec);
    }, 30);
  });

  // 清掉前面 hover 样式测试期间的预取缓存，确保本次点击重新走一次可观测的下载请求
  await page.evaluate(() => { window.__twgif.clearCaches(); window.__gmUrls.length = 0; });
  const downloadPromise = page.waitForEvent('download', { timeout: 180000 });
  const clickAt = Date.now();
  await page.locator('[data-twgif-menu="1"]').click();

  let menuOpenAfterClick = true;
  for (let i = 0; i < 40 && menuOpenAfterClick; i++) {
    await page.waitForTimeout(50);
    menuOpenAfterClick = await page.evaluate(() =>
      Array.from(document.querySelectorAll('[role="menu"]')).some(m => m.getBoundingClientRect().width > 0));
  }
  console.log('menu closed after click:', !menuOpenAfterClick);
  assert(!menuOpenAfterClick, '点击后 X 菜单应收起');

  // 轮询 toast，抓一张真实任务的中间进度截图（下载慢时 0% 可能停留很久，继续等到编码阶段）
  let realShot = false;
  const shotDeadline = Date.now() + 120000;
  while (!realShot && Date.now() < shotDeadline) {
    await page.waitForTimeout(25);
    const s = await readToast(page, '[data-twgif-job]');
    if (s && s.mode === 'determinate' && /正在生成|正在下载|正在取色/.test(s.label)) {
      const v = Number(s.val);
      if (v > 0 && v < 100) {
        const clip = await page.evaluate(() => {
          const cards = document.querySelectorAll('[data-twgif-job]');
          const t = cards[cards.length - 1];
          const r = t.getBoundingClientRect();
          return {
            x: Math.max(0, r.x + window.scrollX - 24),
            y: Math.max(0, r.y + window.scrollY - 24),
            width: Math.ceil(r.width + 48),
            height: Math.ceil(r.height + 48),
          };
        });
        await page.screenshot({ path: path.join(root, 'dev', 'toast-real.png'), clip });
        realShot = true;
      }
    }
  }
  console.log('real progress screenshot:', realShot);

  const download = await downloadPromise;
  const clickToSaveMs = Date.now() - clickAt;
  console.log('click → download event ms:', clickToSaveMs);
  const outX = path.join(root, 'dev', 'out-x.gif');
  await download.saveAs(outX);
  console.log('download:', download.suggestedFilename(), fs.statSync(outX).size, 'bytes');
  assert(download.suggestedFilename() === 'tctm52_2133203457381384649.gif', '下载文件名应为 tctm52_2133203457381384649.gif');
  const gmUrls = await page.evaluate(() => window.__gmUrls.slice());
  console.log('GM requests:', JSON.stringify(gmUrls));

  await page.waitForTimeout(500);
  const finalToast = await readToast(page, '[data-twgif-job]');
  console.log('final toast:', JSON.stringify(finalToast));
  assert(finalToast && finalToast.label === '已保存 tctm52_2133203457381384649.gif · 已复制', '完成 toast 文案应正确');
  assert(finalToast.mode === 'hidden' && finalToast.trackDisplay === 'none', '完成后进度条应隐藏');

  const clipX = await page.evaluate(() => {
    const calls = window.__richClipCalls || [];
    const c = calls[calls.length - 1];
    if (!c) return null;
    const html = c.data && c.data['text/html'];
    const m = String(html || '').match(/^<img\s+src="data:image\/gif;base64,([^"]+)"/);
    return {
      count: calls.length,
      types: c.types || [],
      mimes: c.mimes || {},
      plain: c.data && c.data['text/plain'],
      gmCalls: (window.__clipCalls || []).length,
      b64: m ? m[1] : null,
    };
  });
  console.log('clipboard call:', JSON.stringify({ count: clipX && clipX.count, types: clipX && clipX.types, plain: clipX && clipX.plain, b64Len: clipX && clipX.b64 && clipX.b64.length }));
  assert(clipX && clipX.types.includes('text/html') && clipX.types.includes('text/plain') && clipX.b64,
    '真实页面完成后应同时把 GIF HTML data URL 与纯文本写入剪贴板');
  assert(clipX.plain === 'tctm52_2133203457381384649.gif',
    '真实页面剪贴板纯文本应为文件名，实际: ' + JSON.stringify(clipX.plain));
  assert(clipX.mimes['text/html'] === 'text/html' && clipX.mimes['text/plain'] === 'text/plain',
    '真实页面两个 Blob 的 MIME 应正确，实际: ' + JSON.stringify(clipX.mimes));
  assert(Buffer.from(clipX.b64, 'base64').equals(fs.readFileSync(outX)),
    '真实页面剪贴板 HTML 内嵌的 GIF 应与下载文件逐字节一致');

  const toastLog = await page.evaluate(() => {
    clearInterval(window.__toastRec);
    return window.__toastLog;
  });
  console.log('toast stage log (' + toastLog.length + ' records):');
  for (const r of toastLog) {
    console.log('  ', JSON.stringify({ mode: r.mode, label: r.label, pct: r.pct, val: r.val, ratio: r.ratio, anims: r.anims, bg: r.bg }));
  }

  const analyze = toastLog.filter(r => /正在解析/.test(r.label));
  const dlRecs = toastLog.filter(r => /正在下载/.test(r.label));
  const palRecs = toastLog.filter(r => /正在取色/.test(r.label));
  const encRecs = toastLog.filter(r => /正在生成/.test(r.label));

  const usedDirect = /video\.twimg\.com\/tweet_video\/.+\.mp4/.test(gmUrls[0] || '');
  console.log('used direct video url (skipped API):', usedDirect);
  if (directVideo) {
    assert(gmUrls[0] === directVideo,
      `有直链时应先请求 DOM 视频地址 ${directVideo}，实际: ${gmUrls[0]}`);
  } else {
    assert(/^https:\/\/cdn\.syndication\.twimg\.com\/tweet-result\?/.test(gmUrls[0] || ''),
      '无直链时应先请求 tweet-result 接口，实际: ' + gmUrls[0]);
  }
  if (usedDirect && analyze.length === 0) {
    assert(gmUrls.length === 1, '直链成功时应只发一次视频请求，不请求 API，实际: ' + JSON.stringify(gmUrls));
    console.log('直链路径生效：跳过 tweet-result 接口');
  } else {
    assert(analyze.length >= 1 && analyze.every(r => r.mode === 'indeterminate' && r.trackDisplay === 'block' && r.anims >= 1),
      '解析阶段应显示不定进度条动画');
    assert(analyze[0].bg === menu.style.bg, `解析 toast 背景(${analyze[0].bg})应跟随 X 菜单(${menu.style.bg})`);
  }
  assert(dlRecs.length >= 1, '真实页面应记录到“正在下载”阶段');
  assert(dlRecs.every(r => r.mode === 'determinate' && r.trackDisplay === 'block' && r.anims === 0),
    '真实页面“正在下载”应显示 determinate 进度条');
  assert(dlRecs.every(r => Math.abs(r.ratio - Number(r.val) / 100) <= 0.02), '下载进度条填充比例应等于百分比');
  assert(dlRecs.every((r, i) => i === 0 || Number(r.val) >= Number(dlRecs[i - 1].val)), '下载进度应递增');
  assert(palRecs.length >= 1 && palRecs.every(r => r.mode === 'determinate' && r.anims === 0 && Math.abs(r.ratio - Number(r.val) / 100) <= 0.02),
    '取色阶段应显示 determinate 进度条且比例一致');
  assert(encRecs.length >= 2 && encRecs.every(r => r.mode === 'determinate' && r.trackDisplay === 'block' && r.anims === 0 && Math.abs(r.ratio - Number(r.val) / 100) <= 0.02),
    '编码阶段应显示 determinate 进度条且比例一致');
  const encVals = encRecs.map(r => Number(r.val));
  assert(encVals.every((v, i) => i === 0 || v >= encVals[i - 1]), '编码进度应单调递增');
  assert(encVals[encVals.length - 1] >= 80, '编码进度应接近完成，实际: ' + encVals.join(','));

  const gif = parseGif(fs.readFileSync(outX));
  console.log('gif:', JSON.stringify({
    width: gif.width, height: gif.height, frames: gif.frames.length,
    delaysCs: Array.from(new Set(gif.frames.map(f => f.delay))),
    sha256: sha256(outX),
  }));
  const harnessHash = sha256(path.join(root, 'dev', 'out.gif'));
  console.log('hash matches harness out.gif:', sha256(outX) === harnessHash);
  assert(gif.width === 480 && gif.height === 480 && gif.frames.length === 27, 'GIF 规格应为 480x480 / 27 帧');
  assert(sha256(outX) === harnessHash, '真实 x.com 下载的 GIF 应与本地 harness 一致');

  // 6) 右键回复里的第二个 GIF，确认 ID/文件名对应那条回复
  await page.waitForTimeout(1200);
  const videoCount = await page.locator('video').count();
  console.log('video count:', videoCount);
  if (videoCount >= 2) {
    const rc3 = await rightClickGifAndWait(page, 1, 'reply');
    console.log('reply right-click ok, attempts:', rc3.attempt, 'menus:', JSON.stringify(rc3.state.menus));
    const menu3 = await page.evaluate(readXMenu);
    console.log('reply menu texts:', menu3.items.map(i => i.text).join(' | '));
    const dl2Promise = page.waitForEvent('download', { timeout: 180000 });
    await page.locator('[data-twgif-menu="1"]').click();
    const dl2 = await dl2Promise;
    const out2 = path.join(root, 'dev', 'out-x-reply.gif');
    await dl2.saveAs(out2);
    console.log('reply download:', dl2.suggestedFilename(), fs.statSync(out2).size, 'bytes');
    assert(/^[A-Za-z0-9]+_2133419896012931073\.gif$/.test(dl2.suggestedFilename()),
      '回复 GIF 文件名应对应回复推文 ID，实际: ' + dl2.suggestedFilename());
  }

  console.log('E2E-X PASS');
  await browser.close().catch(() => {});
  process.exit(0);
})().catch(err => {
  console.error('E2E-X FAILED:', err);
  process.exit(1);
});
