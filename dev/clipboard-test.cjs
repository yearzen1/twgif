'use strict';

// 路线0（纯油猴）：GIF 生成后以 text/html + text/plain 双格式写入剪贴板
// 运行：NODE_PATH=<含 playwright-core 的 node_modules> node dev/clipboard-test.cjs
const http = require('http');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');

const root = path.resolve(__dirname, '..');
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };

function assert(cond, msg) {
  if (!cond) throw new Error('断言失败: ' + msg);
}

function startServer() {
  return new Promise(resolve => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent(req.url.split('?')[0]);
      if (urlPath === '/favicon.ico') { res.writeHead(204); res.end(); return; }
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

const hasFormat = (res, f) => !!(res && res.formats && res.formats.join('+') === f);

(async () => {
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage();
  page.on('pageerror', e => console.log('[pageerror]', e.message));
  await page.goto(`${base}/dev/harness.html`);
  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  await page.waitForFunction('window.__ready === true', null, { timeout: 15000 });

  // 1) 默认：自动复制开启、保存文件关闭；菜单里能切换两者
  const boot = await page.evaluate(() => ({
    hasApi: typeof window.__twgif.copyGifToClipboard === 'function',
    enabled: typeof window.__twgif.isAutoCopyEnabled === 'function' ? window.__twgif.isAutoCopyEnabled() : null,
    toggle: typeof window.__menuCommands['切换自动复制到剪贴板'] === 'function',
    enabledDefault: !('twgif.copy' in window.__store),
    hasSaveApi: typeof window.__twgif.isSaveFileEnabled === 'function',
    saveEnabled: typeof window.__twgif.isSaveFileEnabled === 'function' ? window.__twgif.isSaveFileEnabled() : null,
    saveDefaultStored: 'twgif.save' in window.__store,
    toggleSave: typeof window.__menuCommands['切换保存 GIF 文件'] === 'function',
    mockError: window.__richClipMockError || null,
  }));
  console.log('boot:', JSON.stringify(boot));
  assert(!boot.mockError, 'rich clipboard mock 注入失败: ' + boot.mockError);
  assert(boot.hasApi, '应暴露 copyGifToClipboard');
  assert(boot.enabled === true, '默认应开启自动复制到剪贴板');
  assert(boot.toggle, '应注册“切换自动复制到剪贴板”菜单命令');
  assert(boot.hasSaveApi && boot.saveEnabled === false, '默认应关闭保存文件（仅进剪贴板）');
  assert(!boot.saveDefaultStored, '默认不写入 twgif.save 配置');
  assert(boot.toggleSave, '应注册“切换保存 GIF 文件”菜单命令');

  // 2) 小 GIF：一次写入 text/html（data URL 图片）+ text/plain（文件名），不走 GM 回退
  const small = await page.evaluate(async () => {
    const bytes = new Uint8Array(64);
    for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 13 + 5) & 0xff;
    bytes.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 0);
    window.__clipCalls.length = 0;
    window.__richClipCalls.length = 0;
    window.__clipShouldThrow = true; // 双格式成功时不应碰 GM_setClipboard
    let res;
    try {
      res = await window.__twgif.copyGifToClipboard(bytes, 'alice_123.gif');
    } finally {
      window.__clipShouldThrow = false;
    }
    const call = window.__richClipCalls[window.__richClipCalls.length - 1];
    const html = call && call.data && call.data['text/html'];
    return {
      res,
      types: call && call.types,
      mimes: call && call.mimes,
      html,
      plain: call && call.data && call.data['text/plain'],
      b64: html && (html.match(/base64,([^"]+)"/) || [])[1],
      expected: btoa(String.fromCharCode(...bytes)),
      fallbackCalls: window.__clipCalls.length,
    };
  });
  console.log('small:', JSON.stringify({ res: small.res, types: small.types, plain: small.plain, prefix: small.html && small.html.slice(0, 48) }));
  assert(small.res && small.res.ok === true, '小 GIF 应复制成功');
  assert(hasFormat(small.res, 'html+text'), '成功时应返回 formats=["html","text"]，实际: ' + JSON.stringify(small.res));
  assert(small.types && small.types.includes('text/html') && small.types.includes('text/plain'),
    'ClipboardItem 应同时包含 text/html 与 text/plain，实际: ' + JSON.stringify(small.types));
  assert(small.mimes['text/html'] === 'text/html' && small.mimes['text/plain'] === 'text/plain',
    '两个 Blob 的 MIME 应分别为 text/html 与 text/plain，实际: ' + JSON.stringify(small.mimes));
  assert(/^<img\s+src="data:image\/gif;base64,[A-Za-z0-9+/=]+"/.test(small.html || ''), 'HTML 应以 <img src="data:image/gif;base64,..."> 开头');
  assert(small.b64 === small.expected, '小 GIF base64 应与原始字节一致');
  assert(/alice_123\.gif/.test(small.html || ''), 'HTML 应带上文件名（alt）便于排查');
  assert(small.plain === 'alice_123.gif', '纯文本应严格等于文件名，实际: ' + JSON.stringify(small.plain));
  assert(small.fallbackCalls === 0, '双格式写入成功时不应回退调用 GM_setClipboard');

  // 3) 大 GIF（> 0x8000 分块边界）：分块 base64 必须无损、不能爆栈，纯文本仍是文件名
  const BIG = 200 * 1024 + 123;
  const large = await page.evaluate(async (size) => {
    const bytes = new Uint8Array(size);
    for (let i = 0; i < size; i++) bytes[i] = (i * 31 + 7) & 0xff;
    bytes.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00], 0);
    window.__richClipCalls.length = 0;
    const res = await window.__twgif.copyGifToClipboard(bytes, 'big.gif');
    const call = window.__richClipCalls[window.__richClipCalls.length - 1];
    const html = call && call.data && call.data['text/html'];
    const b64 = html && (html.match(/base64,([^"]+)"/) || [])[1];
    let mismatch = -1;
    if (b64) {
      const bin = atob(b64);
      if (bin.length !== size) mismatch = bin.length;
      for (let i = 0; i < bin.length && i < size; i++) {
        if (bin.charCodeAt(i) !== bytes[i]) { mismatch = i; break; }
      }
    }
    return { res, b64Len: b64 ? b64.length : 0, mismatch, plain: call && call.data && call.data['text/plain'] };
  }, BIG);
  console.log('large:', JSON.stringify(large));
  assert(large.res && large.res.ok === true && hasFormat(large.res, 'html+text'), '大 GIF 应复制成功且为双格式');
  assert(large.b64Len === Math.ceil(BIG / 3) * 4, '大 GIF base64 长度应正确，实际: ' + large.b64Len);
  assert(large.mismatch === -1, '大 GIF base64 解码后应与原始字节一致，首个差异: ' + large.mismatch);
  assert(large.plain === 'big.gif', '大 GIF 纯文本应为文件名，实际: ' + JSON.stringify(large.plain));

  // 4) 双格式写入被拒 → 回退 GM_setClipboard(html)，仍算复制成功（formats=["html"]）
  const fallback = await page.evaluate(async () => {
    window.__richClipShouldReject = true;
    window.__clipCalls.length = 0;
    window.__richClipCalls.length = 0;
    let res;
    try {
      res = await window.__twgif.copyGifToClipboard(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 9, 9, 9]), 'fallback.gif');
    } finally {
      window.__richClipShouldReject = false;
    }
    const call = window.__clipCalls[window.__clipCalls.length - 1];
    return {
      res,
      info: call && call.info,
      data: call && call.data,
      richCalls: window.__richClipCalls.length,
      gmCalls: window.__clipCalls.length,
    };
  });
  console.log('fallback:', JSON.stringify({ res: fallback.res, info: fallback.info, gmCalls: fallback.gmCalls, richCalls: fallback.richCalls }));
  assert(fallback.res && fallback.res.ok === true, '回退成功时仍应返回 ok=true');
  assert(hasFormat(fallback.res, 'html'), '回退成功时 formats 应为 ["html"]，实际: ' + JSON.stringify(fallback.res));
  assert(fallback.gmCalls === 1 && fallback.info === 'html', '回退应调用一次 GM_setClipboard(html)');
  assert(/^<img\s+src="data:image\/gif;base64,/.test(fallback.data || '') && /fallback\.gif/.test(fallback.data || ''),
    '回退写入的 HTML 应包含 GIF data URL 与文件名');

  // 5) 双格式与 GM 回退都失败：不抛错，返回 ok=false / formats=[]
  const bothFail = await page.evaluate(async () => {
    window.__richClipShouldReject = true;
    window.__clipShouldThrow = true;
    let res;
    try {
      res = await window.__twgif.copyGifToClipboard(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]), 'x.gif');
    } catch (e) {
      return { threw: String(e) };
    } finally {
      window.__richClipShouldReject = false;
      window.__clipShouldThrow = false;
    }
    return { threw: null, res };
  });
  console.log('bothFail:', JSON.stringify(bothFail));
  assert(bothFail.threw === null, '剪贴板全部失败时 copyGifToClipboard 不应向外抛: ' + bothFail.threw);
  assert(bothFail.res && bothFail.res.ok === false && Array.isArray(bothFail.res.formats) && bothFail.res.formats.length === 0,
    '全部失败时应返回 { ok:false, formats:[] }，实际: ' + JSON.stringify(bothFail.res));

  // 6) 菜单开关：切换后持久化
  const toggle = await page.evaluate(() => {
    window.__menuCommands['切换自动复制到剪贴板']();
    const off = { enabled: window.__twgif.isAutoCopyEnabled(), stored: window.__store['twgif.copy'], alert: window.__alerts.at(-1) };
    window.__menuCommands['切换自动复制到剪贴板']();
    const on = { enabled: window.__twgif.isAutoCopyEnabled(), stored: window.__store['twgif.copy'], alert: window.__alerts.at(-1) };
    return { off, on };
  });
  console.log('toggle:', JSON.stringify(toggle));
  assert(toggle.off.enabled === false && toggle.off.stored && toggle.off.stored.enabled === false,
    '第一次切换应关闭并写入 twgif.copy.enabled=false');
  assert(/关闭/.test(toggle.off.alert || ''), '关闭时应 alert 提示已关闭，实际: ' + toggle.off.alert);
  assert(toggle.on.enabled === true && toggle.on.stored && toggle.on.stored.enabled === true,
    '第二次切换应重新开启并持久化');
  assert(/开启/.test(toggle.on.alert || ''), '开启时应 alert 提示已开启，实际: ' + toggle.on.alert);

  // 7) 保存文件开关：默认关闭，切换后持久化并弹窗提示
  const saveToggle = await page.evaluate(() => {
    window.__menuCommands['切换保存 GIF 文件']();
    const on = { enabled: window.__twgif.isSaveFileEnabled(), stored: window.__store['twgif.save'], alert: window.__alerts.at(-1) };
    window.__menuCommands['切换保存 GIF 文件']();
    const off = { enabled: window.__twgif.isSaveFileEnabled(), stored: window.__store['twgif.save'], alert: window.__alerts.at(-1) };
    return { on, off };
  });
  console.log('saveToggle:', JSON.stringify(saveToggle));
  assert(saveToggle.on.enabled === true && saveToggle.on.stored && saveToggle.on.stored.enabled === true,
    '第一次切换应开启保存文件并写入 twgif.save.enabled=true');
  assert(/开启/.test(saveToggle.on.alert || ''), '开启保存文件时应 alert 提示已开启，实际: ' + saveToggle.on.alert);
  assert(saveToggle.off.enabled === false && saveToggle.off.stored && saveToggle.off.stored.enabled === false,
    '第二次切换应关闭保存文件并持久化');
  assert(/关闭/.test(saveToggle.off.alert || ''), '关闭保存文件时应 alert 提示已关闭，实际: ' + saveToggle.off.alert);

  // 8) 持久化：开启保存文件 + 关闭自动复制后重载，两个开关状态都应生效
  await page.evaluate(() => {
    window.__menuCommands['切换保存 GIF 文件']();
    window.__menuCommands['切换自动复制到剪贴板']();
  });
  await page.reload();
  await page.waitForFunction('window.__ready === true', null, { timeout: 15000 });
  const reloaded = await page.evaluate(() => ({
    copy: window.__twgif.isAutoCopyEnabled(),
    save: window.__twgif.isSaveFileEnabled(),
  }));
  console.log('reloaded:', JSON.stringify(reloaded));
  assert(reloaded.copy === false, '持久化的关闭自动复制状态应在重载后生效');
  assert(reloaded.save === true, '持久化的开启保存文件状态应在重载后生效');

  await browser.close();
  server.close();
  console.log('clipboard-test: all passed');
})().catch(err => {
  console.error(err);
  process.exit(1);
});
