'use strict';

// 转码耗时基准：同一视频预热后多次跑 videoToGif，分阶段计时并校验 GIF 字节未变。
// 用法：node dev/bench.cjs   （需要 NODE_PATH 指向 playwright-core，代理访问 X）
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
const crypto = require('crypto');
const { execFile } = require('child_process');
const { chromium } = require('playwright-core');

const root = path.resolve(__dirname, '..');
const TEST_PROXY = process.env.TWGIF_TEST_PROXY || 'http://127.0.0.1:10808';
const BASELINE_SHA = 'f78a8bb431bdaf465ec5bec6764afbcd9af33f8f582988121a008959dc152e59';
const TEST_ID = '2133203457381384649';
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };

function assert(cond, msg) {
  if (!cond) throw new Error('断言失败: ' + msg);
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function gmFetch(target, cb) {
  const args = ['-sS', '-L', '--max-time', '170', '-x', TEST_PROXY, '-A', 'Mozilla/5.0',
    '-w', '\n%{http_code}', target];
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
      if (urlPath === '/favicon.ico') { res.writeHead(204); res.end(); return; }
      if (urlPath === '/__gm') {
        const target = new URL(req.url, 'http://localhost').searchParams.get('url') || '';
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

(async () => {
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await (await browser.newContext()).newPage();
  page.on('pageerror', e => console.log('[pageerror]', e.message));

  await page.goto(`${base}/dev/harness.html`);
  await page.waitForFunction('window.__ready === true', null, { timeout: 15000 });

  // 只拉一次网络：API + 视频，之后所有计时都只测浏览器内转码
  const prep = await page.evaluate(async () => {
    const req = o => new Promise((res, rej) => window.GM_xmlhttpRequest({ ...o, onload: res, onerror: rej }));
    const id = '2133203457381384649';
    const token = ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
    const api = 'https://cdn.syndication.twimg.com/tweet-result?id=' + id + '&token=' + token + '&lang=zh-cn';

    let t0 = performance.now();
    const r = await req({ method: 'GET', url: api, responseType: 'json' });
    const apiMs = performance.now() - t0;
    const variant = r.response.mediaDetails[0].video_info.variants[0];

    t0 = performance.now();
    const d = await req({ method: 'GET', url: variant.url, responseType: 'arraybuffer' });
    const downloadMs = performance.now() - t0;

    const blob = new Blob([d.response], { type: 'video/mp4' });
    const obj = URL.createObjectURL(blob);
    const probe = document.createElement('video');
    probe.muted = true;
    probe.src = obj;
    await new Promise(res => probe.addEventListener('loadedmetadata', res, { once: true }));
    window.__bench = { obj, size: blob.size };
    return {
      apiMs: +apiMs.toFixed(0),
      downloadMs: +downloadMs.toFixed(0),
      videoBytes: blob.size,
      videoW: probe.videoWidth,
      videoH: probe.videoHeight,
      duration: +probe.duration.toFixed(3),
    };
  });
  console.log('网络一次性准备:', JSON.stringify(prep));

  const RUNS = 3;
  const results = [];
  for (let k = 0; k <= RUNS; k++) {
    const r = await page.evaluate(async () => {
      const t0 = performance.now();
      const events = [];
      const gif = await window.__twgif.videoToGif(window.__bench.obj, (stage, done, total) => {
        events.push({ t: +(performance.now() - t0).toFixed(1), stage, done, total });
      });
      const totalMs = +(performance.now() - t0).toFixed(1);
      const digest = await crypto.subtle.digest('SHA-256', gif);
      const sha = Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('');
      return { totalMs, bytes: gif.length, events, sha };
    });
    const pal = r.events.filter(e => e.stage === 'palette');
    const enc = r.events.filter(e => e.stage === 'encode');
    const palDone = pal.length ? pal[pal.length - 1].t : 0;
    const encFirst = enc.length ? enc[0].t : 0;
    const encLast = enc.length ? enc[enc.length - 1].t : 0;
    const r1 = v => +v.toFixed(1);
    const m = {
      totalMs: r.totalMs,
      bytes: r.bytes,
      sha: r.sha,
      palettePhaseMs: palDone,
      quantizeAndFirstFrameMs: r1(encFirst - palDone),
      restEncodeMs: r1(encLast - encFirst),
      perFrameMs: enc.length > 1 ? r1((encLast - encFirst) / (enc.length - 1)) : 0,
    };
    if (k === 0) {
      console.log('预热:', JSON.stringify(m));
    } else {
      results.push(m);
      console.log(`第 ${k} 次: total=${m.totalMs}ms | 取色采样=${m.palettePhaseMs}ms | 量化+首帧=${m.quantizeAndFirstFrameMs}ms | 其余 ${enc.length - 1} 帧编码=${m.restEncodeMs}ms (${m.perFrameMs}ms/帧) | ${m.bytes}B`);
    }
    assert(r.bytes > 0, '应生成非空 GIF');
    assert(r.sha === BASELINE_SHA, `GIF SHA-256 应与 v0.3.0 产物逐字节一致，实际 ${r.sha}`);
  }

  const totals = results.map(r => r.totalMs).sort((a, b) => a - b);
  const median = totals[Math.floor(totals.length / 2)];
  console.log(`中位转码耗时: ${median}ms（v0.3.0 基线约 700ms）`);
  console.log('GIF SHA-256 与 v0.3.0 一致:', BASELINE_SHA);

  await browser.close().catch(() => {});
  server.close();
  process.exit(0);
})().catch(err => {
  console.error('BENCH FAILED:', err);
  process.exit(1);
});
