'use strict';

// 路线0（纯油猴）：GIF 生成后自动以 HTML data URL 写入剪贴板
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

  // 1) 默认开启：打开页面后菜单里能切到自动复制开关
  const boot = await page.evaluate(() => ({
    hasApi: typeof window.__twgif.copyGifToClipboard === 'function',
    enabled: typeof window.__twgif.isAutoCopyEnabled === 'function' ? window.__twgif.isAutoCopyEnabled() : null,
    toggle: typeof window.__menuCommands['切换自动复制到剪贴板'] === 'function',
    enabledDefault: !('twgif.copy' in window.__store),
  }));
  console.log('boot:', JSON.stringify(boot));
  assert(boot.hasApi, '应暴露 copyGifToClipboard');
  assert(boot.enabled === true, '默认应开启自动复制到剪贴板');
  assert(boot.toggle, '应注册“切换自动复制到剪贴板”菜单命令');

  // 2) 小 GIF：写 HTML data URL，info 为 html，base64 可无损还原
  const small = await page.evaluate(() => {
    const bytes = new Uint8Array(64);
    for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 13 + 5) & 0xff;
    bytes.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61], 0);
    window.__clipCalls.length = 0;
    const ok = window.__twgif.copyGifToClipboard(bytes, 'alice_123.gif');
    const call = window.__clipCalls[window.__clipCalls.length - 1];
    return {
      ok,
      info: call && call.info,
      data: call && call.data,
      b64: call && (call.data.match(/base64,([^"]+)"/) || [])[1],
      expected: btoa(String.fromCharCode(...bytes)),
    };
  });
  console.log('small:', JSON.stringify({ ok: small.ok, info: small.info, prefix: small.data && small.data.slice(0, 48) }));
  assert(small.ok === true, '小 GIF 应复制成功');
  assert(small.info === 'html', 'GM_setClipboard 类型应为 html，实际: ' + small.info);
  assert(/^<img\s+src="data:image\/gif;base64,[A-Za-z0-9+/=]+"/.test(small.data || ''), '剪贴板 HTML 应以 <img src="data:image/gif;base64,..."> 开头');
  assert(small.b64 === small.expected, '小 GIF base64 应与原始字节一致');
  assert(/alice_123\.gif/.test(small.data || ''), 'HTML 应带上文件名（alt）便于排查');

  // 3) 大 GIF（> 0x8000 分块边界）：分块 base64 必须无损、不能爆栈
  const BIG = 200 * 1024 + 123;
  const large = await page.evaluate((size) => {
    const bytes = new Uint8Array(size);
    for (let i = 0; i < size; i++) bytes[i] = (i * 31 + 7) & 0xff;
    bytes.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00], 0);
    window.__clipCalls.length = 0;
    const ok = window.__twgif.copyGifToClipboard(bytes, 'big.gif');
    const call = window.__clipCalls[window.__clipCalls.length - 1];
    const b64 = call && (call.data.match(/base64,([^"]+)"/) || [])[1];
    let mismatch = -1;
    if (b64) {
      const bin = atob(b64);
      if (bin.length !== size) mismatch = bin.length;
      for (let i = 0; i < bin.length && i < size; i++) {
        if (bin.charCodeAt(i) !== bytes[i]) { mismatch = i; break; }
      }
    }
    return { ok, b64Len: b64 ? b64.length : 0, mismatch };
  }, BIG);
  console.log('large:', JSON.stringify(large));
  assert(large.ok === true, '大 GIF 应复制成功');
  assert(large.b64Len === Math.ceil(BIG / 3) * 4, '大 GIF base64 长度应正确，实际: ' + large.b64Len);
  assert(large.mismatch === -1, '大 GIF base64 解码后应与原始字节一致，首个差异: ' + large.mismatch);

  // 4) GM_setClipboard 抛错时只返回 false，不能让任务失败
  const thrown = await page.evaluate(() => {
    window.__clipShouldThrow = true;
    window.__clipCalls.length = 0;
    let ok;
    try {
      ok = window.__twgif.copyGifToClipboard(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]), 'x.gif');
    } catch (e) {
      window.__clipShouldThrow = false;
      return { threw: String(e) };
    }
    window.__clipShouldThrow = false;
    return { threw: null, ok, calls: window.__clipCalls.length };
  });
  console.log('throw:', JSON.stringify(thrown));
  assert(thrown.threw === null, '剪贴板抛错时 copyGifToClipboard 不应再向外抛: ' + thrown.threw);
  assert(thrown.ok === false, '剪贴板抛错时应返回 false');

  // 5) 菜单开关：切换后持久化，并在关闭时跳过复制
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

  // 6) 关闭后：模拟持久化配置重新加载，默认关闭状态生效
  await page.evaluate(() => {
    window.__store['twgif.copy'] = { enabled: false };
  });
  await page.reload();
  await page.waitForFunction('window.__ready === true', null, { timeout: 15000 });
  const reloaded = await page.evaluate(() => window.__twgif.isAutoCopyEnabled());
  console.log('reloaded enabled:', reloaded);
  assert(reloaded === false, '持久化的关闭状态应在重载后生效');

  await browser.close();
  server.close();
  console.log('clipboard-test: all passed');
})().catch(err => {
  console.error(err);
  process.exit(1);
});
