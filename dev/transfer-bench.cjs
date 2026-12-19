'use strict';

// 下载链路 Benchmark：对比 curl 单连接（GM 基线近似）、页面 fetch 冷缓存、页面 fetch 热缓存、页面 fetch Range 4 路并发。
// 用法：NODE_PATH=<含 playwright-core 的 node_modules> node dev/transfer-bench.cjs
// 环境变量 TWGIF_TEST_PROXY 覆盖代理地址（默认 http://127.0.0.1:10808）。
const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { chromium } = require('playwright-core');

const root = path.resolve(__dirname, '..');
const PROXY = process.env.TWGIF_TEST_PROXY || 'http://127.0.0.1:10808';
const TIMEOUT_MS = Number(process.env.TWGIF_BENCH_TIMEOUT || 12000);
const ROUNDS = Math.max(1, Number(process.env.TWGIF_BENCH_ROUNDS || 2));
const SKIP_LARGE = process.env.TWGIF_BENCH_SKIP_LARGE === '1';

const SAMPLES = [
  ['gif-26K', 26791, 'https://video.twimg.com/tweet_video/FeU5fh1XkA0vDAE.mp4'],
  ['gif-51K', 52343, 'https://video.twimg.com/tweet_video/HZqpGpCasAAP54U.mp4'],
  ['gif-140K', 143651, 'https://video.twimg.com/tweet_video/DeyBINOUwAAbuif.mp4'],
  ['video-375K', 384065, 'https://video.twimg.com/ext_tw_video/1450961789542338565/pu/vid/1280x720/rxTNJogMBo3hdV51.mp4?tag=12'],
  ['video-729K', 746638, 'https://video.twimg.com/amplify_video/2120218949774098432/vid/avc1/480x270/Zql3fnUzOybZklYm.mp4?tag=29'],
  ['video-4.9M', 5075579, 'https://video.twimg.com/ext_tw_video/1879171688824528896/pu/vid/avc1/720x1066/SbpTwbj519EZPLZs.mp4'],
];

const sleep = ms => new Promise(r => setTimeout(r, ms));

function median(nums) {
  const a = nums.filter(n => typeof n === 'number' && isFinite(n)).sort((x, y) => x - y);
  if (!a.length) return null;
  return a[Math.floor(a.length / 2)];
}

function curlSingle(url) {
  return new Promise(resolve => {
    const t0 = Date.now();
    const args = ['-sS', '-L', '--max-time', String(Math.ceil(TIMEOUT_MS / 1000)),
      '-x', PROXY, '-A', 'Mozilla/5.0', '-o', 'NUL', '-w', '%{http_code} %{size_download}', url];
    execFile('curl.exe', args, { encoding: 'utf8', timeout: TIMEOUT_MS + 5000 }, (err, stdout) => {
      const ms = Date.now() - t0;
      if (err) { resolve({ ok: false, ms, error: String(err.message || err).slice(0, 80) }); return; }
      const [code, size] = String(stdout).trim().split(' ');
      resolve({ ok: code === '200' || code === '206', status: Number(code), bytes: Number(size), ms });
    });
  });
}

function startServer() {
  return new Promise(resolve => {
    const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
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
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await (await browser.newContext()).newPage();
  page.on('pageerror', e => console.log('[pageerror]', e.message));
  // 用 x.com 真实 origin 跑页面 fetch（video.twimg.com 会校验 Origin/Referer，localhost 会 403）
  await page.route('https://x.com/**', route => route.fulfill({
    status: 200,
    contentType: 'text/html; charset=utf-8',
    body: '<!doctype html><html><head><title>twgif transfer bench</title></head><body>bench</body></html>',
  }));
  await page.goto('https://x.com/twgif-bench');

  const samples = SKIP_LARGE ? SAMPLES.filter(s => s[1] < 2 * 1024 * 1024) : SAMPLES;
  const results = new Map(); // name -> { curl:[], cold:[], warm:[], range4:[] }
  const sizes = {};
  for (const [name, size] of samples) {
    results.set(name, { curl: [], cold: [], warm: [], range4: [] });
    sizes[name] = size;
  }

  for (let round = 1; round <= ROUNDS; round++) {
    for (const [name, , url] of samples) {
      const bucket = results.get(name);
      // 交替顺序降低单策略偏向
      const steps = [
        ['curl', () => curlSingle(url)],
        ['cold', () => page.evaluate(async ({ url, timeout }) => {
          const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), timeout);
          const t0 = performance.now();
          try {
            const r = await fetch(url, { credentials: 'omit', cache: 'no-store', signal: ac.signal });
            if (!r.ok) return { ok: false, status: r.status, ms: Math.round(performance.now() - t0) };
            const reader = r.body.getReader(); let bytes = 0;
            for (;;) { const p = await reader.read(); if (p.done) break; bytes += p.value.byteLength; }
            return { ok: true, status: r.status, bytes, ms: Math.round(performance.now() - t0) };
          } catch (e) {
            return { ok: false, error: String(e && e.name || e), ms: Math.round(performance.now() - t0) };
          } finally { clearTimeout(timer); }
        }, { url, timeout: TIMEOUT_MS })],
        ['warm', () => page.evaluate(async ({ url, timeout }) => {
          const drain = async cacheMode => {
            const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), timeout);
            try {
              const r = await fetch(url, { credentials: 'omit', cache: cacheMode, signal: ac.signal });
              if (!r.ok) return { ok: false, status: r.status };
              const reader = r.body.getReader(); let bytes = 0;
              for (;;) { const p = await reader.read(); if (p.done) break; bytes += p.value.byteLength; }
              return { ok: true, status: r.status, bytes };
            } catch (e) {
              return { ok: false, error: String(e && e.name || e) };
            } finally { clearTimeout(timer); }
          };
          // 先按默认缓存策略拉一次预热浏览器 HTTP 缓存（不计时），再测命中缓存的 fetch
          await drain('default');
          const t0 = performance.now();
          const r = await drain('default');
          return Object.assign({}, r, { ms: Math.round(performance.now() - t0) });
        }, { url, timeout: TIMEOUT_MS })],
      ];
      if (sizes[name] >= 300 * 1024) {
        steps.push(['range4', () => page.evaluate(async ({ url, total, timeout }) => {
          const n = 4; const part = Math.ceil(total / n);
          const t0 = performance.now();
          const ranges = [];
          for (let i = 0; i < n; i++) {
            const s = i * part, e = Math.min(total - 1, (i + 1) * part - 1);
            if (s <= e) ranges.push([s, e]);
          }
          const jobs = ranges.map(([s, e]) => (async () => {
            const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), timeout);
            try {
              const r = await fetch(url, { credentials: 'omit', cache: 'no-store', headers: { Range: `bytes=${s}-${e}` }, signal: ac.signal });
              if (!r.ok) return { ok: false, status: r.status };
              const buf = await r.arrayBuffer();
              return { ok: r.status === 206, bytes: buf.byteLength };
            } catch (err) {
              return { ok: false, error: String(err && err.name || err) };
            } finally { clearTimeout(timer); }
          })());
          const parts = await Promise.all(jobs);
          const bytes = parts.reduce((a, p) => a + (p.bytes || 0), 0);
          return { ok: parts.every(p => p.ok) && bytes === total, bytes, ms: Math.round(performance.now() - t0), parts: parts.map(p => p.status || p.error || 'ok') };
        }, { url, total: sizes[name], timeout: TIMEOUT_MS })]);
      }
      if (round === 2) steps.reverse();
      for (const [key, fn] of steps) {
        const r = await fn();
        bucket[key].push(r);
        console.log(`r${round} ${name} ${key}: ${JSON.stringify(r)}`);
        await sleep(150);
      }
    }
  }

  console.log('\n=== MEDIAN SUMMARY (ms / MB/s) ===');
  console.log('sample | size | curl | fetch-cold | fetch-warm | range4');
  for (const [name] of samples) {
    const b = results.get(name);
    const fmt = (key, bytes) => {
      const oks = b[key].filter(r => r.ok);
      const ms = median(oks.map(r => r.ms));
      if (ms == null) return 'FAIL';
      const mbps = bytes ? (bytes / 1048576) / (ms / 1000) : null;
      return `${ms}ms${mbps ? ' (' + mbps.toFixed(2) + 'MB/s)' : ''} [${oks.length}/${b[key].length}]`;
    };
    const sz = sizes[name] ? (sizes[name] / 1024).toFixed(0) + 'KB' : '?';
    console.log(`${name} | ${sz} | ${fmt('curl', sizes[name])} | ${fmt('cold', sizes[name])} | ${fmt('warm', sizes[name])} | ${fmt('range4', sizes[name])}`);
  }

  await browser.close().catch(() => {});
  process.exit(0);
})().catch(err => {
  console.error('transfer-bench failed:', err);
  process.exit(1);
});
