'use strict';

// Edge 关闭时偶发 Playwright 内部 TargetClosedError，忽略即可
process.on('uncaughtException', err => {
  const s = String(err);
  if (s.includes('TargetClosedError') || s.includes('Target page, context or browser has been closed')) {
    process.exit(0);
  }
  console.error(err);
  process.exit(1);
});

const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { chromium } = require('playwright-core');
const { parseGif } = require('./gif-info.cjs');

const root = path.resolve(__dirname, '..');
const TEST_PROXY = process.env.TWGIF_TEST_PROXY || 'http://127.0.0.1:10808';
const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.gif': 'image/gif',
  '.png': 'image/png',
};

function assert(cond, msg) {
  if (!cond) throw new Error('断言失败: ' + msg);
}

// 模拟 GM_xmlhttpRequest：绕过页面 CORS，用 curl + 代理访问上游
function gmFetch(target, cb) {
  const args = ['-sS', '-L', '--max-time', '170', '-x', TEST_PROXY, '-A', 'Mozilla/5.0'];
  if (/^https:\/\/cdn\.syndication\.twimg\.com\//.test(target)) {
    args.push('-H', 'Origin: https://platform.twitter.com');
  }
  args.push('-w', '\n%{http_code}', target);
  execFile('curl.exe', args, { encoding: 'buffer', maxBuffer: 300 * 1024 * 1024 }, (err, stdout, stderr) => {
    if (err) {
      cb({ error: String(err.message || err) + ' ' + (stderr ? String(stderr) : '') });
      return;
    }
    const idx = stdout.lastIndexOf(0x0a);
    const status = parseInt(stdout.slice(idx + 1).toString('latin1').trim(), 10) || 0;
    const body = idx >= 0 ? stdout.slice(0, idx) : stdout;
    cb({ status, bodyBase64: body.toString('base64') });
  });
}

function startServer() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent(req.url.split('?')[0]);

      if (urlPath === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }

      if (urlPath === '/__gm') {
        const q = new URL(req.url, 'http://localhost').searchParams;
        const target = q.get('url') || '';
        if (!/^https:\/\/(cdn\.syndication\.twimg\.com|video\.twimg\.com)\//.test(target)) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'bad target' }));
          return;
        }
        gmFetch(target, env => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(env));
        });
        return;
      }

      const file = path.join(root, urlPath);
      if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream' });
      fs.createReadStream(file).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

const readMenu = () => {
  const menu = document.querySelector('[role="menu"]');
  if (!menu) return null;
  const visible = menu.getBoundingClientRect().width > 0;
  const items = Array.from(menu.querySelectorAll('[role="menuitem"]')).map(it => {
    const cs = getComputedStyle(it);
    const svg = it.querySelector('svg');
    const sr = svg ? svg.getBoundingClientRect() : { width: 0, height: 0 };
    return {
      text: (it.textContent || '').trim(),
      injected: it.getAttribute('data-twgif-menu') === '1',
      menu: it.getAttribute('data-twgif-menu') || '',
      height: cs.height,
      padding: cs.padding,
      radius: cs.borderRadius,
      fontSize: cs.fontSize,
      fontWeight: cs.fontWeight,
      color: cs.color,
      gap: cs.gap,
      iconW: sr.width,
      iconH: sr.height,
      iconViewBox: svg ? svg.getAttribute('viewBox') : null,
    };
  });
  return { visible, items };
};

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
    pctDisplay: spans[1] ? getComputedStyle(spans[1]).display : '',
    val: track ? track.getAttribute('aria-valuenow') : null,
    trackDisplay: track ? getComputedStyle(track).display : '',
    trackW: tr.width,
    fillW: fr.width,
    ratio: tr.width ? +(fr.width / tr.width).toFixed(3) : null,
    anims: fill ? fill.getAnimations().length : 0,
    bg: getComputedStyle(t).backgroundColor,
    fg: getComputedStyle(t).color,
    border: getComputedStyle(t).borderColor,
    trackBg: track ? getComputedStyle(track).backgroundColor : '',
    fillBg: fill ? getComputedStyle(fill).backgroundColor : '',
    radius: getComputedStyle(t).borderRadius,
    clipboard: t.dataset.clipboard || '',
    clipboardFormats: t.dataset.clipboardFormats || '',
    saved: t.dataset.saved || '',
    text: t.innerText.replace(/\n+/g, ' | '),
  };
}, sel);

// 从采集到的 __richClipCalls 里取出最近一次 navigator.clipboard.write 的双格式内容
const readClipboard = page => page.evaluate(() => {
  const calls = window.__richClipCalls || [];
  const c = calls[calls.length - 1];
  if (!c) return null;
  const html = c.data && c.data['text/html'];
  const m = String(html || '').match(/^<img\s+src="data:image\/gif;base64,([^"]+)"/);
  return {
    count: calls.length,
    types: c.types || [],
    mimes: c.mimes || {},
    b64: m ? m[1] : null,
    plain: c.data && c.data['text/plain'],
  };
});

(async () => {
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1000, height: 800 } });
  const page = await ctx.newPage();

  page.on('console', m => console.log('[console]', m.text()));
  page.on('pageerror', e => console.log('[pageerror]', e.message));

  await page.goto(`${base}/dev/harness.html`);
  await page.waitForFunction('window.__ready === true', null, { timeout: 15000 });

  // 0) 默认不保存文件（仅复制），本文件后续要验证下载流程，先切到保存开启
  const saveDefault = await page.evaluate(() => ({
    enabled: typeof window.__twgif.isSaveFileEnabled === 'function' ? window.__twgif.isSaveFileEnabled() : null,
    toggle: typeof window.__menuCommands['切换保存 GIF 文件'] === 'function',
  }));
  console.log('save default:', JSON.stringify(saveDefault));
  assert(saveDefault.enabled === false, '默认应关闭保存文件，实际: ' + saveDefault.enabled);
  assert(saveDefault.toggle, '应注册“切换保存 GIF 文件”菜单命令');
  await page.evaluate(() => window.__menuCommands['切换保存 GIF 文件']());
  const saveOn = await page.evaluate(() => window.__twgif.isSaveFileEnabled());
  assert(saveOn === true, '切换后应开启保存文件');

  // 1) 操作栏按钮已移除
  const btnCount = await page.locator('.twgif-btn').count();
  console.log('toolbar buttons:', btnCount);
  assert(btnCount === 0, '不应再注入操作栏按钮');

  // 2) 右键视频 → 菜单出现原生项 + 注入项
  const videoBox = await page.locator('#video-a').boundingBox();
  const vx = videoBox.x + videoBox.width / 2;
  const vy = videoBox.y + videoBox.height / 2;

  await page.mouse.click(vx, vy, { button: 'right' });
  await page.waitForTimeout(500);

  const menu1 = await page.evaluate(readMenu);
  console.log('menu after right-click:', JSON.stringify(menu1, null, 2));
  assert(menu1 && menu1.visible, '右键视频应弹出菜单');
  assert(menu1.items.length === 3, 'GIF 菜单应有 3 项（原生 + 保存 GIF + 保存视频），实际: ' + menu1.items.length);
  assert(menu1.items[0].text === '复制 GIF 地址', '第一项应为原生“复制 GIF 地址”');
  assert(menu1.items[1].text === '保存 GIF 图片', '第二项应为“保存 GIF 图片”');
  assert(menu1.items[1].injected && menu1.items[1].menu === '1', '第二项应带 data-twgif-menu=1');
  assert(menu1.items[1].iconViewBox === '0 0 24 24', '注入项应带下载图标');
  assert(menu1.items[2].text === '保存视频' && menu1.items[2].menu === 'video',
    '第三项应为“保存视频”且带 data-twgif-menu=video');
  assert(menu1.items[2].iconViewBox === '0 0 24 24', '保存视频项应带下载图标（原生项有图标时）');

  const a = menu1.items[0], b = menu1.items[1], c = menu1.items[2];
  for (const k of ['height', 'padding', 'radius', 'fontSize', 'fontWeight', 'color', 'gap', 'iconW', 'iconH']) {
    assert(a[k] === b[k], `注入项 ${k}(${b[k]}) 应与原生项(${a[k]})一致`);
    assert(a[k] === c[k], `保存视频项 ${k}(${c[k]}) 应与原生项(${a[k]})一致`);
  }

  // 3) hover 高亮（data-highlighted）：分别 hover 原生项和注入项，背景应一致
  await page.hover('#x-menu [data-native="1"]');
  const nativeBg = await page.evaluate(() => getComputedStyle(document.querySelector('[data-native="1"]')).backgroundColor);
  await page.hover('#x-menu [data-twgif-menu="1"]');
  const hoverBg = await page.evaluate(() => getComputedStyle(document.querySelector('[data-twgif-menu="1"]')).backgroundColor);
  await page.hover('#x-menu [data-twgif-menu="video"]');
  const hoverBgVideo = await page.evaluate(() => getComputedStyle(document.querySelector('[data-twgif-menu="video"]')).backgroundColor);
  console.log('hover bg: native=' + nativeBg + ' gif=' + hoverBg + ' video=' + hoverBgVideo);
  assert(hoverBg === nativeBg && hoverBg !== 'rgba(0, 0, 0, 0)', 'GIF 项 hover 高亮背景应与原生项一致');
  assert(hoverBgVideo === nativeBg, '保存视频项 hover 高亮背景应与原生项一致');
  await page.mouse.move(5, 5);

  // 4) 关闭后重新右键，不能重复注入
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  assert((await page.evaluate(readMenu)) === null || !(await page.evaluate(readMenu)).visible, 'Escape 应关闭菜单');
  const menuScansAfterClose = await page.evaluate(async () => {
    const orig = document.querySelectorAll.bind(document);
    let calls = 0;
    document.querySelectorAll = function (sel) {
      if (sel === '[role="menu"]') calls++;
      return orig(sel);
    };
    try {
      for (let i = 0; i < 4; i++) {
        const d = document.createElement('div');
        d.setAttribute('data-twgif-observer-test', String(i));
        document.body.appendChild(d);
        await new Promise(r => setTimeout(r, 70));
        d.remove();
        await new Promise(r => setTimeout(r, 70));
      }
    } finally {
      document.querySelectorAll = orig;
    }
    return calls;
  });
  assert(menuScansAfterClose === 0,
    '菜单关闭后 MutationObserver 不应继续扫描菜单，实际扫描 ' + menuScansAfterClose + ' 次');
  console.log('menu observer stopped after close: true');
  await page.mouse.click(vx, vy, { button: 'right' });
  await page.waitForTimeout(500);
  const menu2 = await page.evaluate(readMenu);
  assert(menu2 && menu2.items.length === 3, '重新右键后仍应只有 3 项，不能重复注入');
  console.log('re-open menu items:', menu2.items.map(i => i.text).join(' | '));

  // 4b) 引用推文：引用卡片没有自己的 role=group，但离 video 最近的状态链接属于被引用推文
  const quoteResolve = await page.evaluate(() => {
    const v = document.querySelector('#video-quote');
    return { targets: window.__twgif.collectTweetTargets(v) };
  });
  console.log('quote targets:', JSON.stringify(quoteResolve));
  assert(quoteResolve.targets[0] && quoteResolve.targets[0].id === '3333333333333333333' &&
    quoteResolve.targets[0].author === 'quoteduser', '引用卡片里的视频应优先解析为被引用推文 ID/作者');
  assert(quoteResolve.targets.some(t => t.id === '2222222222222222222' && t.author === 'replyuser'),
    '外层回复 ID 应保留在回退候选中');

  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  const qbox = await page.locator('#video-quote').boundingBox();
  await page.mouse.click(qbox.x + qbox.width / 2, qbox.y + qbox.height / 2, { button: 'right' });
  await page.waitForTimeout(500);
  const quoteMenu = await page.evaluate(readMenu);
  assert(quoteMenu && quoteMenu.visible && quoteMenu.items.length === 3 &&
    quoteMenu.items[1].text === '保存 GIF 图片' && quoteMenu.items[2].text === '保存视频',
    '引用推文 GIF 也应注入保存 GIF 与保存视频菜单');
  const quoteCtx = await page.evaluate(() => ({
    id: window.__twgif.lastCtx.id,
    author: window.__twgif.lastCtx.author,
    candidates: window.__twgif.lastCtx.candidates,
  }));
  console.log('quote ctx:', JSON.stringify(quoteCtx));
  assert(quoteCtx.id === '3333333333333333333' && quoteCtx.author === 'quoteduser',
    '右键引用推文 GIF 时 lastCtx 应使用被引用推文');
  assert(Array.isArray(quoteCtx.candidates) && quoteCtx.candidates[0].id === '3333333333333333333',
    'lastCtx 应带上候选列表');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
  await page.mouse.click(vx, vy, { button: 'right' });
  await page.waitForTimeout(500);
  assert((await page.evaluate(readMenu)).items.length === 3, '回到主推文 GIF 菜单应仍可注入');

  // 5) 直接测 toast 进度条 UI（浅色主题）
  const near = async (name, sel = '#twgif-toast') => {
    const clip = await page.evaluate((selector) => {
      const list = document.querySelectorAll(selector);
      const el = list[list.length - 1];
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        x: Math.max(0, Math.floor(r.x - 24)),
        y: Math.max(0, Math.floor(r.y - 24)),
        width: Math.ceil(r.width + 48),
        height: Math.ceil(r.height + 48),
      };
    }, sel);
    if (!clip) return;
    await page.screenshot({ path: path.join(root, 'dev', name), clip });
  };

  await page.evaluate(() => window.__twgif.toast('正在解析…', 0, 'indeterminate'));
  await page.waitForTimeout(200);
  const tInd = await readToast(page);
  console.log('toast indeterminate:', JSON.stringify(tInd));
  assert(tInd.mode === 'indeterminate', '解析阶段应为不定进度');
  assert(tInd.trackDisplay === 'block', '不定进度应显示轨道');
  assert(tInd.anims >= 1, '不定进度应有滑动动画');
  assert(tInd.pctDisplay === 'none' && tInd.val === null, '不定进度不应显示百分比');
  assert(tInd.fillBg === 'rgb(29, 155, 240)', '填充应为 X 蓝');
  assert(tInd.bg === 'rgb(255, 255, 255)' && tInd.fg === 'rgb(15, 20, 25)', '浅色 toast 应跟随菜单配色');
  assert(tInd.trackBg === 'rgba(15, 20, 25, 0.1)', '浅色轨道颜色应对');
  assert(tInd.radius === '16px', 'toast 应为 16px 圆角卡片');
  await near('toast-analyze.png');

  await page.evaluate(() => window.__twgif.toast('正在下载视频…', 0, 42));
  await page.waitForTimeout(320);
  const t42 = await readToast(page);
  console.log('toast 42%:', JSON.stringify(t42));
  assert(t42.mode === 'determinate' && t42.val === '42' && t42.pct === '42%', '42% 进度数值应正确');
  assert(t42.pctDisplay !== 'none', 'determinate 模式应显示百分比');
  assert(t42.anims === 0, 'determinate 模式不应有滑动动画');
  assert(Math.abs(t42.ratio - 0.42) < 0.03, `42% 填充宽度比例应≈0.42，实际 ${t42.ratio}`);
  assert(t42.label === '正在下载视频…', '标签应为阶段文案');
  await near('toast-download.png');

  await page.evaluate(() => window.__twgif.toast('正在下载视频…', 0, 100));
  await page.waitForTimeout(320);
  const t100 = await readToast(page);
  console.log('toast 100%:', JSON.stringify(t100));
  assert(t100.val === '100' && t100.pct === '100%' && t100.ratio > 0.97, '100% 时填充应满格');

  await page.evaluate(() => window.__twgif.toast('已保存 x.gif', 3000));
  await page.waitForTimeout(120);
  const tHid = await readToast(page);
  console.log('toast hidden bar:', JSON.stringify(tHid));
  assert(tHid.mode === 'hidden' && tHid.trackDisplay === 'none', '完成态应隐藏进度条');
  assert(tHid.text === '已保存 x.gif', '完成态只显示文字');

  // 5b) 深色主题：切到深色菜单 → 重新右键捕获主题 → toast 跟随换色
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
  await page.evaluate(() => document.body.classList.add('dark'));
  await page.mouse.click(vx, vy, { button: 'right' });
  await page.waitForTimeout(500);
  assert((await page.evaluate(readMenu)).items.length === 3, '深色主题下菜单仍应注入');
  await page.evaluate(() => window.__twgif.toast('正在下载视频…', 0, 65));
  await page.waitForTimeout(320);
  const tDark = await readToast(page);
  console.log('toast dark 65%:', JSON.stringify(tDark));
  assert(tDark.bg === 'rgb(0, 0, 0)', '深色 toast 背景应为黑');
  assert(tDark.fg === 'rgb(231, 233, 234)', '深色 toast 文字应跟随菜单');
  assert(tDark.trackBg === 'rgba(255, 255, 255, 0.18)', '深色轨道颜色应对');
  assert(Math.abs(tDark.ratio - 0.65) < 0.03, `深色 65% 填充比例应≈0.65，实际 ${tDark.ratio}`);
  await near('toast-dark.png');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(250);
  await page.evaluate(() => document.body.classList.remove('dark'));
  await page.mouse.click(vx, vy, { button: 'right' });
  await page.waitForTimeout(500);
  assert((await page.evaluate(readMenu)).items.length === 3, '浅色主题重新右键仍应注入');

  // 5c) 点击注入项跑完整任务：菜单收起、各阶段进度条出现、下载 GIF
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
        ratio: tr.width ? +(fr.width / tr.width).toFixed(3) : null,
        trackDisplay: getComputedStyle(track).display,
        anims: fill.getAnimations().length,
      };
      const last = window.__toastLog[window.__toastLog.length - 1];
      if (!last || JSON.stringify(last) !== JSON.stringify(rec)) window.__toastLog.push(rec);
    }, 40);
  });

  // 清掉右键预解析/缓存，确保本用例完整走一遍“解析不定进度 → 下载 → 取色 → 编码”
  await page.evaluate(() => window.__twgif.clearCaches());
  const downloadPromise = page.waitForEvent('download', { timeout: 180000 });
  await page.click('#x-menu [data-twgif-menu="1"]');

  let jobShot = false;
  const jobShotDeadline = Date.now() + 60000;
  while (!jobShot && Date.now() < jobShotDeadline) {
    await page.waitForTimeout(25);
    const s = await readToast(page, '[data-twgif-job]');
    const v = s ? Number(s.val) : NaN;
    if (s && s.mode === 'determinate' && /正在下载/.test(s.label) && v >= 10 && v <= 90) {
      await near('toast-job.png', '[data-twgif-job]');
      jobShot = true;
    }
  }
  console.log('job progress screenshot:', jobShot);

  const download = await downloadPromise;
  const outPath = path.join(root, 'dev', 'out.gif');
  await download.saveAs(outPath);
  console.log('download filename:', download.suggestedFilename());
  assert(download.suggestedFilename() === 'tctm52_2133203457381384649.gif', '下载文件名应为 作者_推文ID.gif');

  await page.waitForTimeout(500);
  const finalToast = await readToast(page, '[data-twgif-job]');
  console.log('final toast:', JSON.stringify(finalToast));
  assert(finalToast.text === '已保存 tctm52_2133203457381384649.gif · 已复制', '完成 toast 文案应正确');
  assert(finalToast.clipboard === 'copied', '完成态 data-clipboard 应为 copied，实际: ' + finalToast.clipboard);
  assert(finalToast.clipboardFormats === 'html+text', '完成态 data-clipboard-formats 应为 html+text，实际: ' + finalToast.clipboardFormats);
  assert(finalToast.saved === 'saved', '保存开启时完成态 data-saved 应为 saved，实际: ' + finalToast.saved);
  assert(finalToast.mode === 'hidden' && finalToast.trackDisplay === 'none', '完成后进度条应隐藏');

  const clip0 = await readClipboard(page);
  console.log('clipboard:', JSON.stringify({ count: clip0 && clip0.count, types: clip0 && clip0.types, plain: clip0 && clip0.plain, b64Len: clip0 && clip0.b64 && clip0.b64.length }));
  assert(clip0 && clip0.types.includes('text/html') && clip0.types.includes('text/plain'),
    '完成后应通过 navigator.clipboard.write 同时写入 text/html 与 text/plain');
  assert(clip0.plain === 'tctm52_2133203457381384649.gif',
    '剪贴板纯文本应等于文件名，实际: ' + JSON.stringify(clip0.plain));
  assert(clip0.mimes['text/html'] === 'text/html' && clip0.mimes['text/plain'] === 'text/plain',
    '剪贴板两个 Blob 的 MIME 应正确，实际: ' + JSON.stringify(clip0.mimes));
  assert(clip0.b64, '剪贴板 text/html 应以 <img src="data:image/gif;base64,..."> 开头');
  assert(Buffer.from(clip0.b64, 'base64').equals(fs.readFileSync(outPath)),
    '剪贴板 HTML 内嵌 GIF 应与下载的 out.gif 逐字节一致');

  const toastLog = await page.evaluate(() => {
    clearInterval(window.__toastRec);
    return window.__toastLog;
  });
  console.log('toast stage log (' + toastLog.length + ' records):');
  for (const r of toastLog) {
    console.log('  ', JSON.stringify({ mode: r.mode, label: r.label, pct: r.pct, val: r.val, ratio: r.ratio, anims: r.anims }));
  }

  const analyze = toastLog.filter(r => /正在解析/.test(r.label));
  const downloadRecs = toastLog.filter(r => /正在下载/.test(r.label));
  const paletteRecs = toastLog.filter(r => /正在取色/.test(r.label));
  const encodeRecs = toastLog.filter(r => /正在生成/.test(r.label));

  assert(analyze.some(r => r.mode === 'indeterminate' && r.trackDisplay === 'block' && r.anims >= 1),
    '记录中应看到“正在解析”的不定进度条动画');
  assert(downloadRecs.length >= 2, '记录中应多次看到“正在下载”阶段');
  assert(downloadRecs.every(r => r.mode === 'determinate' && r.trackDisplay === 'block'),
    '下载阶段应全程显示 determinate 进度条');
  assert(downloadRecs.every(r => r.anims === 0), '下载阶段不应残留滑动动画');
  assert(downloadRecs.every(r => Math.abs(r.ratio - Number(r.val) / 100) <= 0.02),
    '下载阶段填充比例应等于百分比');
  const dlVals = downloadRecs.map(r => Number(r.val));
  assert(dlVals.some(v => v > 0 && v < 100), '下载进度应出现 0–100 之间的中间值，实际: ' + dlVals.join(','));
  assert(dlVals.every((v, i) => i === 0 || v >= dlVals[i - 1]), '下载进度应单调递增: ' + dlVals.join(','));
  assert(dlVals[dlVals.length - 1] >= 80,
    '下载进度应接近 100%（最后一步与下一阶段可能在 40ms 采样间隔内切换），实际: ' + dlVals.join(','));

  assert(paletteRecs.length >= 1 && paletteRecs.every(r => r.mode === 'determinate'),
    '取色阶段应显示 determinate 进度条');
  assert(paletteRecs.every(r => r.anims === 0 && Math.abs(r.ratio - Number(r.val) / 100) <= 0.02),
    '取色阶段填充比例应等于百分比');
  assert(encodeRecs.length >= 2 && encodeRecs.every(r => r.mode === 'determinate' && r.trackDisplay === 'block'),
    '编码阶段应显示 determinate 进度条');
  assert(encodeRecs.every(r => r.anims === 0 && Math.abs(r.ratio - Number(r.val) / 100) <= 0.02),
    '编码阶段填充比例应等于百分比');
  const enVals = encodeRecs.map(r => Number(r.val));
  assert(enVals.every((v, i) => i === 0 || v >= enVals[i - 1]), '编码进度应单调递增: ' + enVals.join(','));
  assert(enVals[enVals.length - 1] >= 90,
    '编码进度应接近完成（最后一帧的 100% 与“已保存”同一任务内完成，40ms 采样可能采不到），实际: ' + enVals.join(','));

  // 5d) directVideoURL：DOM 视频直链 / poster 推导；并验证直链路径跳过 tweet-result
  const directCases = await page.evaluate(() => {
    const dv = window.__twgif.directVideoURL;
    const mp4 = 'https://video.twimg.com/tweet_video/HZqpGpCasAAP54U.mp4';
    return {
      mp4: dv({ currentSrc: '', src: mp4 }),
      mp4Query: dv({ src: 'https://video.twimg.com/ext_tw_video/123/pu/vid/avc1/480x270/abc.mp4?tag=12' }),
      source: dv({ src: 'blob:https://x.com/a', querySelector: () => ({ src: mp4 }) }),
      poster: dv({ src: 'blob:https://x.com/a', poster: 'https://pbs.twimg.com/tweet_video_thumb/HZqpGpCasAAP54U?format=jpg&name=large' }),
      otherPoster: dv({ poster: 'https://pbs.twimg.com/ext_tw_video_thumb/123/pu/img/abc.jpg' }),
      none: dv({}),
    };
  });
  console.log('directVideoURL cases:', JSON.stringify(directCases));
  assert(directCases.mp4 === 'https://video.twimg.com/tweet_video/HZqpGpCasAAP54U.mp4', '应直接取 video.src 的 mp4');
  assert(directCases.mp4Query === 'https://video.twimg.com/ext_tw_video/123/pu/vid/avc1/480x270/abc.mp4?tag=12', '带 query 的 mp4 应保留完整地址');
  assert(directCases.source === 'https://video.twimg.com/tweet_video/HZqpGpCasAAP54U.mp4', '应识别 <source src>');
  assert(directCases.poster === 'https://video.twimg.com/tweet_video/HZqpGpCasAAP54U.mp4', 'blob src 时应从 tweet_video_thumb poster 推导 mp4');
  assert(directCases.otherPoster === null && directCases.none === null, '无可用直链时应返回 null 以回退 API');

  const installToastRecorder = () => page.evaluate(() => {
    window.__toastLog = [];
    clearInterval(window.__toastRec);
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
        ratio: tr.width ? +(fr.width / tr.width).toFixed(3) : null,
        trackDisplay: getComputedStyle(track).display,
        anims: fill.getAnimations().length,
      };
      const last = window.__toastLog[window.__toastLog.length - 1];
      if (!last || JSON.stringify(last) !== JSON.stringify(rec)) window.__toastLog.push(rec);
    }, 40);
  });

  // 5e) 直链任务：只请求视频 URL（不请求 tweet-result），无解析阶段，产出同一 GIF
  await installToastRecorder();
  const directDlPromise = page.waitForEvent('download', { timeout: 180000 });
  await page.evaluate(() => {
    window.__twgif.clearCaches();
    window.__gmUrls = [];
    window.__twgif.runGifJob({
      id: '2133203457381384649',
      author: 'tctm52',
      videoURL: 'https://video.twimg.com/tweet_video/HZqpGpCasAAP54U.mp4',
    });
  });
  const directDl = await directDlPromise;
  const directPath = path.join(root, 'dev', 'out-direct.gif');
  await directDl.saveAs(directPath);
  await page.waitForTimeout(500);
  const directUrls = await page.evaluate(() => window.__gmUrls.slice());
  console.log('direct job GM urls:', JSON.stringify(directUrls));
  assert(directUrls.length === 1 && directUrls[0] === 'https://video.twimg.com/tweet_video/HZqpGpCasAAP54U.mp4',
    '直链路径应只请求一次视频地址，不请求 tweet-result 接口，实际: ' + JSON.stringify(directUrls));
  const directToastLog = await page.evaluate(() => {
    clearInterval(window.__toastRec);
    return window.__toastLog;
  });
  const directAnalyze = directToastLog.filter(r => /正在解析/.test(r.label));
  const directDlRecs = directToastLog.filter(r => /正在下载/.test(r.label));
  assert(directAnalyze.length === 0, '直链路径不应出现“正在解析”阶段');
  assert(directDlRecs.length >= 2 && directDlRecs.every(r => r.mode === 'determinate' && r.trackDisplay === 'block'),
    '直链下载应显示 determinate 进度条');
  const directVals = directDlRecs.map(r => Number(r.val));
  assert(directVals.some(v => v > 0 && v < 100) && directVals.every((v, i) => i === 0 || v >= directVals[i - 1]),
    '直链下载进度应出现中间值并递增: ' + directVals.join(','));
  const directToast = await readToast(page, '[data-twgif-job]');
  console.log('direct final toast:', JSON.stringify(directToast));
  assert(directToast.text === '已保存 tctm52_2133203457381384649.gif · 已复制' && directToast.mode === 'hidden',
    '直链任务完成后应显示已保存并隐藏进度条');
  assert(directToast.clipboard === 'copied' && directToast.clipboardFormats === 'html+text',
    '直链任务完成后 data-clipboard 应为 copied、formats 为 html+text');
  assert(fs.readFileSync(directPath).equals(fs.readFileSync(outPath)), '直链任务产出的 GIF 应与 API 路径完全一致');
  fs.unlinkSync(directPath);

  // 5f) 直链失效（404）→ 自动回退 API 解析并成功产出同一 GIF
  await installToastRecorder();
  const fallbackDlPromise = page.waitForEvent('download', { timeout: 180000 });
  await page.evaluate(() => {
    window.__twgif.clearCaches();
    window.__gmUrls = [];
    window.__twgif.runGifJob({
      id: '2133203457381384649',
      author: 'tctm52',
      videoURL: 'https://video.twimg.com/tweet_video/__twgif_missing__.mp4',
    });
  });
  const fallbackDl = await fallbackDlPromise;
  const fallbackPath = path.join(root, 'dev', 'out-fallback.gif');
  await fallbackDl.saveAs(fallbackPath);
  await page.waitForTimeout(500);
  const fallbackUrls = await page.evaluate(() => window.__gmUrls.slice());
  console.log('fallback job GM urls:', JSON.stringify(fallbackUrls));
  assert(fallbackUrls.length === 3 &&
    fallbackUrls[0] === 'https://video.twimg.com/tweet_video/__twgif_missing__.mp4' &&
    /^https:\/\/cdn\.syndication\.twimg\.com\/tweet-result\?/.test(fallbackUrls[1]) &&
    fallbackUrls[2] === 'https://video.twimg.com/tweet_video/HZqpGpCasAAP54U.mp4',
    '直链失败后应按 badURL → tweet-result → 真实 mp4 的顺序请求，实际: ' + JSON.stringify(fallbackUrls));
  const fallbackToastLog = await page.evaluate(() => {
    clearInterval(window.__toastRec);
    return window.__toastLog;
  });
  assert(fallbackToastLog.some(r => /正在解析/.test(r.label) && r.mode === 'indeterminate'),
    '回退路径应显示“正在解析”不定进度条');
  const fallbackToast = await readToast(page, '[data-twgif-job]');
  assert(fallbackToast.text === '已保存 tctm52_2133203457381384649.gif · 已复制' && fallbackToast.mode === 'hidden',
    '回退路径完成后应显示已保存并隐藏进度条');
  assert(fallbackToast.clipboard === 'copied' && fallbackToast.clipboardFormats === 'html+text',
    '回退路径完成后 data-clipboard 应为 copied、formats 为 html+text');
  assert(fs.readFileSync(fallbackPath).equals(fs.readFileSync(outPath)), '回退路径产出的 GIF 应与 API 路径完全一致');
  fs.unlinkSync(fallbackPath);

  // 5g) 右键引用推文 GIF → 保存：文件名与 toast 应使用被引用推文，而不是外层回复
  await page.evaluate(() => {
    document.querySelector('#video-quote').src =
      'https://video.twimg.com/tweet_video/HZqpGpCasAAP54U.mp4';
  });
  const qbox2 = await page.locator('#video-quote').boundingBox();
  await page.mouse.click(qbox2.x + qbox2.width / 2, qbox2.y + qbox2.height / 2, { button: 'right' });
  await page.waitForTimeout(500);
  const quoteMenu2 = await page.evaluate(readMenu);
  assert(quoteMenu2 && quoteMenu2.visible && quoteMenu2.items.length === 3, '引用推文 GIF 右键菜单应注入成功');
  const quoteDlPromise = page.waitForEvent('download', { timeout: 180000 });
  await page.click('#x-menu [data-twgif-menu="1"]');
  const quoteDl = await quoteDlPromise;
  const quotePath = path.join(root, 'dev', 'out-quote.gif');
  await quoteDl.saveAs(quotePath);
  console.log('quote download filename:', quoteDl.suggestedFilename());
  assert(quoteDl.suggestedFilename() === 'quoteduser_3333333333333333333.gif',
    '引用推文 GIF 应按被引用推文命名，实际: ' + quoteDl.suggestedFilename());
  await page.waitForTimeout(400);
  const quoteToast = await readToast(page, '[data-twgif-job]');
  assert(quoteToast.text === '已保存 quoteduser_3333333333333333333.gif · 已复制',
    '引用推文 GIF 完成 toast 应使用被引用推文命名，实际: ' + quoteToast.text);
  assert(quoteToast.clipboard === 'copied' && quoteToast.clipboardFormats === 'html+text',
    '引用推文任务完成后 data-clipboard 应为 copied、formats 为 html+text');
  assert(fs.readFileSync(quotePath).equals(fs.readFileSync(outPath)),
    '引用推文下载的 GIF 应与主推文 GIF 内容一致');
  fs.unlinkSync(quotePath);

  // 5h) 无直链 + 首个候选（内层被引用推文）解析失败 → 依次尝试外层候选，并按命中的候选命名
  const candDlPromise = page.waitForEvent('download', { timeout: 180000 });
  await page.evaluate(() => {
    window.__twgif.clearCaches();
    window.__gmUrls = [];
    window.__twgif.runGifJob({
      id: '0000000000000000000',
      author: 'missing',
      candidates: [
        { id: '0000000000000000000', author: 'missing' },
        { id: '2133203457381384649', author: 'tctm52' },
      ],
      videoURL: null,
    });
  });
  const candDl = await candDlPromise;
  const candPath = path.join(root, 'dev', 'out-cand.gif');
  await candDl.saveAs(candPath);
  await page.waitForTimeout(500);
  const candUrls = await page.evaluate(() => window.__gmUrls.slice());
  console.log('candidate fallback GM urls:', JSON.stringify(candUrls));
  assert(candUrls.length === 3 &&
    /[?&]id=0+&/.test(candUrls[0]) &&
    /[?&]id=2133203457381384649&/.test(candUrls[1]) &&
    candUrls[2] === 'https://video.twimg.com/tweet_video/HZqpGpCasAAP54U.mp4',
    '候选回退应按 候选1接口 → 候选2接口 → 命中视频 的顺序请求，实际: ' + JSON.stringify(candUrls));
  console.log('candidate fallback filename:', candDl.suggestedFilename());
  assert(candDl.suggestedFilename() === 'tctm52_2133203457381384649.gif',
    '候选回退成功后应按命中的候选命名，实际: ' + candDl.suggestedFilename());
  assert(fs.readFileSync(candPath).equals(fs.readFileSync(outPath)),
    '候选回退产出的 GIF 应与主推文 GIF 内容一致');
  fs.unlinkSync(candPath);

  // 5i) 并发：最多 2 个任务同时跑，第 3 个排队，完成后自动接续
  await page.evaluate(() => {
    window.__maxActive = 0;
    clearInterval(window.__activeRec);
    window.__activeRec = setInterval(() => {
      window.__maxActive = Math.max(window.__maxActive, window.__twgif.activeJobCount());
    }, 20);
  });

  const concDownloads = [];
  const onDownload = d => concDownloads.push(d);
  page.on('download', onDownload);

  const concState = await page.evaluate(() => {
    const url = 'https://video.twimg.com/tweet_video/HZqpGpCasAAP54U.mp4';
    const mk = (id, author) => ({ id, author, videoURL: url });
    window.__twgif.runGifJob(mk('4444444444444444444', 'concurrenta'));
    window.__twgif.runGifJob(mk('5555555555555555555', 'concurrentb'));
    window.__twgif.runGifJob(mk('6666666666666666666', 'concurrentc'));
    return {
      active: window.__twgif.activeJobCount(),
      queued: window.__twgif.queuedJobCount(),
      states: Array.from(document.querySelectorAll('[data-twgif-job]')).map(e => e.dataset.state),
    };
  });
  console.log('concurrency state:', JSON.stringify(concState));
  assert(concState.active === 2, '应同时运行 2 个任务，实际: ' + concState.active);
  assert(concState.queued === 1, '第 3 个任务应排队，实际: ' + concState.queued);
  assert(concState.states.filter(s => s === 'running').length === 2 && concState.states.includes('queued'),
    '任务卡应显示 2 running + 1 queued，实际: ' + JSON.stringify(concState.states));

  const concDeadline = Date.now() + 180000;
  while (concDownloads.length < 3 && Date.now() < concDeadline) await page.waitForTimeout(100);
  page.off('download', onDownload);
  console.log('concurrent downloads:', concDownloads.length);
  assert(concDownloads.length === 3, '三个并发任务都应产出下载，实际: ' + concDownloads.length);

  const concPaths = [];
  for (let i = 0; i < concDownloads.length; i++) {
    const p = path.join(root, 'dev', 'out-conc-' + i + '.gif');
    await concDownloads[i].saveAs(p);
    concPaths.push(p);
  }

  const maxActive = await page.evaluate(() => {
    clearInterval(window.__activeRec);
    return window.__maxActive;
  });
  console.log('max concurrent jobs:', maxActive);
  assert(maxActive === 2, '并发峰值应为 2，实际: ' + maxActive);

  for (const p of concPaths) {
    assert(fs.readFileSync(p).equals(fs.readFileSync(outPath)), '并发任务产出的 GIF 应与主推文 GIF 内容一致');
    fs.unlinkSync(p);
  }

  await page.waitForTimeout(900);
  const concDone = await page.evaluate(() => ({
    states: Array.from(document.querySelectorAll('[data-twgif-job]')).map(e => e.dataset.state),
    active: window.__twgif.activeJobCount(),
    queued: window.__twgif.queuedJobCount(),
  }));
  assert(concDone.active === 0 && concDone.queued === 0,
    '并发任务结束后不应有活动/排队任务，实际: ' + JSON.stringify(concDone));
  assert(concDone.states.length >= 1 && concDone.states.every(s => s === 'done'),
    '并发任务完成后剩余任务卡都应为 done（先完成的卡可能已自动移除），实际: ' + JSON.stringify(concDone.states));

  // 6) 右键文字推文不出菜单/不注入
  const textBox = await page.locator('#tweet-text').boundingBox();
  await page.mouse.click(textBox.x + 20, textBox.y + 20, { button: 'right' });
  await page.waitForTimeout(300);
  assert(!(await page.evaluate(() => window.__menuOpen())), '纯文字推文不应弹出菜单');

  // 7) 校验 GIF
  const buf = fs.readFileSync(outPath);
  const gif = parseGif(buf);

  const distinctFirst = new Set(Array.from(gif.frames[0].indices)).size;
  const mid = Math.floor(gif.frames.length / 2);
  const distinctMid = new Set(Array.from(gif.frames[mid].indices)).size;
  let diff = 0;
  const fa = gif.frames[0].indices;
  const fb = gif.frames[mid].indices;
  for (let i = 0; i < fa.length; i++) if (fa[i] !== fb[i]) diff++;

  const summary = {
    bytes: buf.length,
    magic: buf.toString('latin1', 0, 6),
    width: gif.width,
    height: gif.height,
    palette: gif.palette.length,
    frames: gif.frames.length,
    delaysCs: Array.from(new Set(gif.frames.map(f => f.delay))),
    distinctFirstFrame: distinctFirst,
    distinctMidFrame: distinctMid,
    firstVsMidDiffPixels: diff,
  };
  console.log(JSON.stringify(summary, null, 2));

  assert(summary.magic === 'GIF89a', '应为 GIF89a');
  assert(summary.width === 480 && summary.height === 480, '尺寸应为 480x480');
  assert(summary.frames >= 20 && summary.frames <= 30, '帧数应在 20–30 之间');
  assert(summary.distinctFirstFrame > 20 && diff > 10000, '画面应有内容且在动');
  console.log('E2E PASS');

  await browser.close().catch(() => {});
  server.close();
  process.exit(0);
})().catch(err => {
  console.error('E2E FAILED:', err);
  process.exit(1);
});
