'use strict';

// 真实视频下载耗时基准：比较单连接 GET 与 4 路 Range 并发（经本地代理）。
// 用法：node dev/download-bench.cjs [--range]
// 环境变量 TWGIF_TEST_PROXY 覆盖代理地址（默认 http://127.0.0.1:10808）。
const { execFile } = require('child_process');

const PROXY = process.env.TWGIF_TEST_PROXY || 'http://127.0.0.1:10808';
const WITH_RANGE = process.argv.includes('--range');

// 取自已公开推文/公开接口返回的 video.twimg.com 直链样本，覆盖 GIF 小文件到十几 MB 普通视频
const SAMPLES = [
  ['gif-26K', 'https://video.twimg.com/tweet_video/FeU5fh1XkA0vDAE.mp4'],
  ['gif-51K', 'https://video.twimg.com/tweet_video/HZqpGpCasAAP54U.mp4'],
  ['gif-56K', 'https://video.twimg.com/tweet_video/DBMDLy_U0AAqUWP.mp4'],
  ['gif-140K', 'https://video.twimg.com/tweet_video/DeyBINOUwAAbuif.mp4'],
  ['video-375K', 'https://video.twimg.com/ext_tw_video/1450961789542338565/pu/vid/1280x720/rxTNJogMBo3hdV51.mp4?tag=12'],
  ['video-729K', 'https://video.twimg.com/amplify_video/2120218949774098432/vid/avc1/480x270/Zql3fnUzOybZklYm.mp4?tag=29'],
  ['video-4.9M', 'https://video.twimg.com/ext_tw_video/1879171688824528896/pu/vid/avc1/720x1066/SbpTwbj519EZPLZs.mp4'],
  ['video-11.2M', 'https://video.twimg.com/amplify_video/2120218949774098432/vid/avc1/1280x720/fo5W8W5792Aa_jkL.mp4?tag=29'],
];

function curlText(args, timeoutMs) {
  return new Promise(resolve => {
    const t0 = Date.now();
    execFile('curl.exe', args, { encoding: 'utf8', timeout: timeoutMs }, (err, stdout) => {
      if (err) { resolve({ ok: false, ms: Date.now() - t0, err: String(err.message || err).slice(0, 100) }); return; }
      resolve({ ok: true, ms: Date.now() - t0, out: String(stdout || '') });
    });
  });
}

async function probeSize(url) {
  for (let i = 0; i < 4; i++) {
    const r = await curlText(['-sS', '-L', '--max-time', '12', '-x', PROXY, '-A', 'Mozilla/5.0',
      '-r', '0-0', '-D', '-', '-o', 'NUL', url], 16000);
    if (!r.ok) continue;
    const m = r.out.match(/Content-Range:\s*bytes 0-0\/(\d+)/i);
    if (m) return Number(m[1]);
  }
  return 0;
}

async function singleGet(url) {
  return new Promise(resolve => {
    const t0 = Date.now();
    execFile('curl.exe', ['-sS', '-L', '--max-time', '80', '-x', PROXY, '-A', 'Mozilla/5.0',
      '-o', 'NUL', '-w', '%{http_code} %{size_download}', url], { encoding: 'utf8', timeout: 90000 }, (err, stdout) => {
      const ms = Date.now() - t0;
      if (err) { resolve({ ok: false, ms, err: String(err.message || err).slice(0, 100) }); return; }
      const [code, size] = String(stdout).trim().split(' ');
      resolve({ ok: code === '200' || code === '206', code, bytes: Number(size), ms });
    });
  });
}

async function rangeParallel(url, total, n) {
  const boundary = Math.ceil(total / n);
  const ranges = [];
  for (let i = 0; i < n; i++) {
    const s = i * boundary;
    const e = Math.min(total - 1, (i + 1) * boundary - 1);
    if (s <= e) ranges.push([s, e]);
  }
  const t0 = Date.now();
  const parts = await Promise.all(ranges.map(([s, e]) => new Promise(resolve => {
    execFile('curl.exe', ['-sS', '-L', '--max-time', '80', '-x', PROXY, '-A', 'Mozilla/5.0',
      '-r', `${s}-${e}`, '-o', 'NUL', '-w', '%{http_code} %{size_download}', url],
      { encoding: 'utf8', timeout: 90000 }, (err, stdout) => {
      if (err) { resolve({ ok: false, err: String(err.message || err).slice(0, 80) }); return; }
      const [code, size] = String(stdout).trim().split(' ');
      resolve({ ok: code === '206', code, bytes: Number(size) });
    });
  })));
  const ms = Date.now() - t0;
  const ok = parts.every(p => p.ok) && parts.reduce((a, p) => a + (p.bytes || 0), 0) === total;
  return { ok, ms, parts };
}

(async () => {
  console.log(`proxy=${PROXY}${WITH_RANGE ? ' (含 4 路 Range 对比)' : ''}`);
  for (const [name, url] of SAMPLES) {
    const total = await probeSize(url);
    if (!total) { console.log(`${name}: PROBE FAIL`); continue; }
    const sizeKb = (total / 1024).toFixed(0);
    const single = await singleGet(url);
    let line = `${name} (${sizeKb}KB) single=${single.ok ? single.ms + 'ms' : 'FAIL'}`;
    if (WITH_RANGE && total >= 100 * 1024) {
      const p4 = await rangeParallel(url, total, 4);
      line += ` range4=${p4.ok ? p4.ms + 'ms' : 'FAIL'}`;
    }
    console.log(line);
  }
})();
