'use strict';

// 真实 x.com 回归：回复里引用了另一个带 GIF 的帖子，右键引用卡片里的 GIF 应解析到被引用推文
// 用法：node dev/e2e-x-quote.cjs ["https://x.com/.../status/..."]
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
const { execFile } = require('child_process');
const { chromium } = require('playwright-core');
const { parseGif } = require('./gif-info.cjs');

const TEST_PROXY = process.env.TWGIF_TEST_PROXY || 'http://127.0.0.1:10808';
const TWEET_URL = process.argv[2] || 'https://x.com/vonzoxo/status/2133252463612571692';
const QUOTED_ID = '2132416841335415293';
const QUOTED_AUTHOR = 'vonzoxo';
const QUOTED_MP4 = 'https://video.twimg.com/tweet_video/HZfdxsFboAEphY6.mp4';
const root = path.resolve(__dirname, '..');

function assert(cond, msg) {
  if (!cond) throw new Error('断言失败: ' + msg);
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

async function rightClickQuotedGifAndWait(page) {
  for (let attempt = 1; attempt <= 5; attempt++) {
    const scan = await page.evaluate(() => {
      const vids = Array.from(document.querySelectorAll('video'));
      const info = vids.map((v, i) => ({
        i,
        inQuote: !!v.closest('[role="link"]'),
        src: (v.currentSrc || v.src || '').slice(0, 70),
        poster: (v.poster || '').slice(0, 70),
        y: Math.round(v.getBoundingClientRect().top + window.scrollY),
      }));
      const idx = vids.findIndex(v => {
        const inQuote = !!v.closest('[role="link"]');
        const src = (v.currentSrc || v.src || '') + ' ' + (v.poster || '');
        return inQuote && /tweet_video(?:_thumb)?\//.test(src);
      });
      if (idx >= 0) vids[idx].scrollIntoView({ block: 'center' });
      return { idx, info, scrollY: Math.round(window.scrollY) };
    });
    console.log('video scan:', JSON.stringify(scan));
    if (scan.idx < 0) {
      await page.mouse.wheel(0, 700);
      await page.waitForTimeout(700);
      continue;
    }
    const box = { idx: scan.idx };
    await page.waitForTimeout(500);
    const vbox = await page.locator('video').nth(box.idx).boundingBox();
    assert(vbox && vbox.width > 50, '引用卡片 GIF 不可见');
    await page.mouse.click(vbox.x + vbox.width / 2, vbox.y + vbox.height / 2, { button: 'right' });

    for (let k = 0; k < 12; k++) {
      await page.waitForTimeout(150);
      const injected = await page.evaluate(() => document.querySelectorAll('[data-twgif-menu="1"]').length);
      if (injected > 0) return { attempt, idx: box.idx };
    }
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
  }
  throw new Error('页面上没有找到引用卡片里的 GIF <video>（该回复可能已被删除/折叠，或 X 未向未登录会话展示）');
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
          for (const t of types) data[t] = await (await item.getType(t)).text();
          window.__richClipCalls.push({ types, data });
        },
      },
    });
    window.GM_xmlhttpRequest = function (o) {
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
      if (/\[twgif\]/.test(t)) console.log('[console]', t);
    });
    page.on('pageerror', e => console.log('[pageerror]', e.message));
    try {
      await page.goto(TWEET_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForSelector('video', { state: 'attached', timeout: 40000 });
      await page.waitForTimeout(2500);
      navigated = true;
    } catch (e) {
      console.log('nav attempt', a, String(e.message || e).split('\n')[0].slice(0, 90),
        '| url:', page.url(), '| title:', await page.title().catch(() => ''),
        '| videos:', await page.locator('video').count().catch(() => -1));
      await page.waitForTimeout(1500).catch(() => {});
    }
  }
  assert(navigated, '打开 x.com 失败（代理超时或页面未渲染视频）');
  console.log('goto ok, url:', page.url());

  // 等待回复渲染并滚动加载回复里的引用卡片（X 的回复流可能晚于主推文加载）
  const findQuotedGif = () => page.evaluate(() => {
    return Array.from(document.querySelectorAll('video')).some(v => {
      const src = (v.currentSrc || v.src || '') + ' ' + (v.poster || '');
      return !!v.closest('[role="link"]') && /tweet_video(?:_thumb)?\//.test(src);
    });
  });
  let quotedReady = false;
  for (let i = 0; i < 24 && !quotedReady; i++) {
    quotedReady = await findQuotedGif();
    if (quotedReady) break;
    await page.mouse.wheel(0, 700);
    await page.waitForTimeout(700);
  }
  if (!quotedReady) {
    console.log('quoted gif not found; articles:', await page.locator('article').count(),
      'videos:', await page.locator('video').count(),
      'docH:', await page.evaluate(() => document.documentElement.scrollHeight));
  }

  const code = fs.readFileSync(path.join(root, 'twgif.user.js'), 'utf8');
  await page.evaluate(code);
  await page.waitForTimeout(400);

  const rc = await rightClickQuotedGifAndWait(page);
  console.log('right-click ok, attempts:', rc.attempt, 'video index:', rc.idx);

  const state = await page.evaluate(() => {
    const menu = Array.from(document.querySelectorAll('[role="menu"]'))
      .filter(m => m.getBoundingClientRect().width > 0).pop();
    return {
      menuItems: menu ? Array.from(menu.querySelectorAll('[role="menuitem"]')).map(i => (i.textContent || '').trim()) : [],
      lastCtx: window.__twgif.lastCtx && {
        id: window.__twgif.lastCtx.id,
        author: window.__twgif.lastCtx.author,
        videoURL: window.__twgif.lastCtx.videoURL,
        candidates: window.__twgif.lastCtx.candidates,
      },
    };
  });
  console.log('state:', JSON.stringify(state, null, 2));
  assert(state.menuItems[0] === '复制 GIF 地址' && state.menuItems[1] === '保存 GIF 图片' && state.menuItems[2] === '保存视频',
    '引用推文 GIF 菜单应为原生项 + 保存 GIF 图片 + 保存视频，实际: ' + state.menuItems.join(' | '));
  assert(state.lastCtx && state.lastCtx.id === QUOTED_ID && state.lastCtx.author === QUOTED_AUTHOR,
    `引用推文 GIF 应解析为被引用推文 ${QUOTED_AUTHOR}/${QUOTED_ID}，实际: ${JSON.stringify(state.lastCtx)}`);
  assert(state.lastCtx.candidates && state.lastCtx.candidates[0].id === QUOTED_ID,
    '候选列表第一项应为被引用推文 ID');

  // 接口解析也用被引用推文 ID 验证
  const apiURL = await page.evaluate(id => window.__twgif.resolveMediaURL(id), QUOTED_ID);
  console.log('resolveMediaURL(quoted):', apiURL);
  assert(apiURL === QUOTED_MP4, `被引用推文接口应返回 ${QUOTED_MP4}，实际: ${apiURL}`);

  // 点击注入项 → 下载 GIF，文件名使用被引用推文
  const downloadPromise = page.waitForEvent('download', { timeout: 180000 });
  await page.locator('[data-twgif-menu="1"]').click();
  const download = await downloadPromise;
  const out = path.join(root, 'dev', 'out-x-quote.gif');
  await download.saveAs(out);
  console.log('download:', download.suggestedFilename(), fs.statSync(out).size, 'bytes');
  assert(download.suggestedFilename() === `${QUOTED_AUTHOR}_${QUOTED_ID}.gif`,
    `下载文件名应为 ${QUOTED_AUTHOR}_${QUOTED_ID}.gif，实际: ${download.suggestedFilename()}`);
  await page.waitForTimeout(400);
  const toast = await page.evaluate(() => {
    const cards = document.querySelectorAll('[data-twgif-job]');
    const t = cards[cards.length - 1];
    return t ? t.innerText.replace(/\n+/g, ' | ') : '';
  });
  console.log('final toast:', toast);
  assert(toast.includes(`已保存 ${QUOTED_AUTHOR}_${QUOTED_ID}.gif · 已复制`), '完成 toast 应显示被引用推文文件名与已复制标记，实际: ' + toast);
  const clipQ = await page.evaluate(() => {
    const calls = window.__richClipCalls || [];
    const c = calls[calls.length - 1];
    if (!c) return null;
    const html = c.data && c.data['text/html'];
    const m = String(html || '').match(/^<img\s+src="data:image\/gif;base64,([^"]+)"/);
    return { types: c.types || [], plain: c.data && c.data['text/plain'], b64: m ? m[1] : null };
  });
  assert(clipQ && clipQ.types.includes('text/html') && clipQ.types.includes('text/plain') && clipQ.b64 &&
    Buffer.from(clipQ.b64, 'base64').equals(fs.readFileSync(out)),
    '引用推文完成后剪贴板 HTML 内嵌 GIF 应与下载文件逐字节一致');
  assert(clipQ.plain === `${QUOTED_AUTHOR}_${QUOTED_ID}.gif`,
    '引用推文完成后剪贴板纯文本应为文件名，实际: ' + JSON.stringify(clipQ.plain));

  const gif = parseGif(fs.readFileSync(out));
  console.log('gif:', JSON.stringify({ width: gif.width, height: gif.height, frames: gif.frames.length }));
  assert(gif.width > 0 && gif.height > 0 && gif.frames.length >= 2, '下载文件应为有效动图 GIF');

  console.log('E2E-X-QUOTE PASS');
  await browser.close().catch(() => {});
  process.exit(0);
})().catch(err => {
  console.error('E2E-X-QUOTE FAILED:', err);
  process.exit(1);
});
