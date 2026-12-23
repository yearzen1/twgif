'use strict';

// 预取 / 下载缓存 / 403 回退 / 超限早停测试（本地 mock，不依赖外网）
// 运行：NODE_PATH=<含 playwright-core 的 node_modules> node dev/prefetch-test.cjs
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { chromium } = require('playwright-core');

const root = path.resolve(__dirname, '..');
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
const SAMPLE_MP4 = require('./sample-mp4.cjs');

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

const readLastCard = page => page.evaluate(() => {
  const cards = document.querySelectorAll('[data-twgif-job]');
  const t = cards[cards.length - 1];
  if (!t) return null;
  return {
    text: t.innerText.replace(/\n+/g, ' | '),
    state: t.dataset.state,
    type: t.dataset.jobType || '',
    raw: t,
  };
});

const waitCardDone = async (page, fragment, timeout = 8000) => {
  await page.waitForFunction(f => {
    const cards = document.querySelectorAll('[data-twgif-job][data-state="done"], [data-twgif-job][data-state="failed"]');
    const t = cards[cards.length - 1];
    return t && t.innerText.includes(f);
  }, fragment, { timeout });
  return page.evaluate(() => {
    const cards = document.querySelectorAll('[data-twgif-job]');
    const t = cards[cards.length - 1];
    return t ? { text: t.innerText.replace(/\n+/g, ' | '), state: t.dataset.state, type: t.dataset.jobType || '' } : null;
  });
};

async function installMock(page) {
  await page.evaluate(sampleB64 => {
    const bin = atob(sampleB64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    window.__SAMPLE = bytes.buffer;
    window.__gmCalls = [];
    window.__pageFetchCalls = [];
    window.__gmBehavior = {};
    window.__pageFetchBehavior = {};
    window.__resetMock = opts => {
      const o = opts || {};
      window.__gmCalls = [];
      window.__pageFetchCalls = [];
      window.__gmBehavior = JSON.parse(JSON.stringify(o.gm || {}));
      window.__pageFetchBehavior = JSON.parse(JSON.stringify(o.pageFetch || {}));
      // 未显式开启 pageFetch 的场景视为本地 harness（无 x.com 域名），不应触发页面 fetch 回退
      window.__twgifPageFetch = o.pageFetch ? window.__twgifRealPageFetch : null;
    };
    window.__gmUrls = [];
    window.GM_xmlhttpRequest = function (opts) {
      const call = { url: opts.url, headers: opts.headers || null, aborted: false, at: performance.now() };
      window.__gmCalls.push(call);
      window.__gmUrls.push(opts.url);
      const b = window.__gmBehavior || {};
      let done = false;
      const handle = {
        abort() {
          if (done) return;
          done = true;
          call.aborted = true;
          if (opts.onabort) opts.onabort();
        },
      };
      const finish = res => { if (done) return; done = true; if (opts.onload) opts.onload(res); };
      const fail = err => { if (done) return; done = true; if (opts.onerror) opts.onerror(err); };
      const later = (fn, ms) => setTimeout(() => { if (!done) fn(); }, ms);

      if (/tweet-result\?/.test(opts.url)) {
        const id = (opts.url.match(/[?&]id=([^&]+)/) || [])[1] || '';
        later(() => {
          const status = b.apiStatus || 200;
          if (status !== 200) { finish({ status, response: null }); return; }
          const variants = id === '777'
            ? [{ content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/hls/only.m3u8' }]
            : (b.variants || [
                { content_type: 'video/mp4', url: 'https://video.twimg.com/ext_tw_video/test/480x270/low.mp4', bitrate: 200000 },
                { content_type: 'video/mp4', url: 'https://video.twimg.com/ext_tw_video/test/1280x720/high.mp4', bitrate: 2176000 },
              ]);
          const durationMs = b.durationMs === undefined ? 8000 : b.durationMs;
          if (b.unifiedCard) {
            const unified = {
              type: 'video_website',
              media_entities: {
                '13_2132386892780077056': {
                  id_str: '2132386892780077056',
                  type: 'video',
                  video_info: { duration_millis: durationMs, variants },
                },
              },
            };
            finish({
              status: 200,
              response: {
                mediaDetails: [],
                card: { name: 'unified_card', binding_values: { unified_card: { string_value: JSON.stringify(unified) } } },
              },
            });
            return;
          }
          finish({ status: 200, response: { mediaDetails: [{ video_info: { duration_millis: durationMs, variants } }] } });
        }, b.apiDelay == null ? 30 : b.apiDelay);
        return handle;
      }

      const info = (b.urls && b.urls[opts.url]) || b.defaultVideo || {};
      const delay = info.delay == null ? 20 : info.delay;
      const total = window.__SAMPLE.byteLength;
      let status = info.status || 200;
      if (info.failBefore > 0) {
        info.failBefore--;
        status = info.failStatus || 403;
      }
      if (status !== 200) {
        later(() => finish({ status, response: null }), delay);
        return handle;
      }
      const chunks = info.chunks || 1;
      const chunkDelay = info.chunkDelay == null ? 10 : info.chunkDelay;
      let step = 0;
      const emit = () => {
        if (done) return;
        step++;
        const loaded = Math.min(total, Math.round(total * step / chunks));
        if (opts.onprogress) opts.onprogress({ loaded, total });
        if (done) return;
        if (step < chunks) setTimeout(emit, chunkDelay);
        else setTimeout(() => finish({ status: 200, response: window.__SAMPLE }), 5);
      };
      setTimeout(emit, delay);
      return handle;
    };

    // 仅在测试里挂载：脚本检测到 __twgifPageFetch 时允许页面 fetch 回退
    window.__twgifRealPageFetch = async function (url, opts) {
      window.__pageFetchCalls.push({ url, opts: { credentials: opts && opts.credentials } });
      const pf = window.__pageFetchBehavior || {};
      if (pf.networkError) throw new TypeError('Failed to fetch');
      const status = pf.status || 200;
      if (status !== 200) return new Response('forbidden', { status });
      const sample = window.__SAMPLE;
      const chunks = pf.chunks || 2;
      const size = sample.byteLength;
      const part = Math.ceil(size / chunks);
      let seq = 0;
      const stream = new ReadableStream({
        pull(controller) {
          if (seq >= chunks) { controller.close(); return; }
          const s = seq * part;
          const e = Math.min(size, (seq + 1) * part);
          seq++;
          controller.enqueue(new Uint8Array(sample.slice(s, e)));
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { 'content-length': String(size), 'content-type': 'video/mp4' },
      });
    };
  }, SAMPLE_MP4.toString('base64'));
}

const gmVideoCalls = page => page.evaluate(() =>
  window.__gmCalls.filter(c => !/tweet-result\?/.test(c.url)).map(c => ({ url: c.url, aborted: c.aborted, referer: c.headers && c.headers.Referer })));
const gmApiCalls = page => page.evaluate(() => window.__gmCalls.filter(c => /tweet-result\?/.test(c.url)).map(c => c.url));

const clearCards = page => page.evaluate(() => {
  document.querySelectorAll('[data-twgif-job]').forEach(n => n.remove());
});

async function openMenuOn(page, selector, menuSel, itemSel, right = true) {
  await page.keyboard.press('Escape').catch(() => {});
  await page.waitForTimeout(60);
  const box = await page.locator(selector).boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  if (right) await page.mouse.click(x, y, { button: 'right' });
  await page.waitForSelector(itemSel, { state: 'visible', timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(120);
  return { x, y };
}

(async () => {
  const server = await startServer();
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1100, height: 900 } });
  const page = await ctx.newPage();
  page.on('pageerror', e => console.log('[pageerror]', e.message));
  page.on('console', m => { if (/\[twgif\]/.test(m.text())) console.log('[console]', m.text()); });
  const downloads = [];
  page.on('download', d => downloads.push(d));

  await page.goto(`${base}/dev/harness.html`);
  await page.waitForFunction('window.__ready === true', null, { timeout: 15000 });
  await installMock(page);
  await page.evaluate(() => window.__menuCommands['切换保存 GIF 文件']());

  const DIRECT = 'https://video.twimg.com/tweet_video/HZqpGpCasAAP54U.mp4';
  await page.evaluate(url => { document.querySelector('#video-a').src = url; }, DIRECT);

  // 1) 右键即预解析：tweet-result 在右键时发出，点击复用缓存，不重复请求
  await page.evaluate(() => window.__resetMock({ gm: { defaultVideo: { delay: 10 } } }));
  await page.keyboard.press('Escape');
  const pb = await page.locator('#video-plain').boundingBox();
  const px = pb.x + pb.width / 2, py = pb.y + pb.height / 2;
  await page.mouse.click(px, py, { button: 'right' });
  await page.waitForSelector('#x-menu-video [data-twgif-menu="video"]', { state: 'visible', timeout: 3000 });
  await page.waitForTimeout(20);
  let apis = await gmApiCalls(page);
  assert(apis.length === 1, '右键普通视频应立即预解析一次 tweet-result，实际: ' + JSON.stringify(apis));
  const apiCall = await page.evaluate(() => window.__gmCalls.find(c => /tweet-result\?/.test(c.url)));
  assert(apiCall && apiCall.headers && apiCall.headers.Origin === 'https://platform.twitter.com',
    'tweet-result 请求应带 Origin: https://platform.twitter.com，实际: ' + JSON.stringify(apiCall && apiCall.headers));
  const sigInfo = await page.evaluate(() => {
    const u = new URL(window.__gmCalls.find(c => /tweet-result\?/.test(c.url)).url);
    const sig = window.__twgif.getSignature('4444444444444444444');
    const keys = Object.keys(sig);
    const fixture = window.__twgif.getSignature('2133203457381384649');
    return {
      keys: keys.length,
      allMatch: keys.length >= 4 && keys.every(k => u.searchParams.get(k) === sig[k]),
      fixture: fixture,
    };
  });
  assert(sigInfo.allMatch, 'tweet-result URL 应附带由推文 ID 派生的签名参数，实际: ' + JSON.stringify(sigInfo));
  assert(sigInfo.fixture.i3vect === '9r9s08lwfg3q' && sigInfo.fixture.l44htl === '608rps4rjo7f' &&
    sigInfo.fixture['6psewm'] === 'cnf8yzsdzq2b' && sigInfo.fixture['7rrotj'] === '1k9ey8w48758',
    'getSignature 结果应与 react-tweet #229 基准一致，实际: ' + JSON.stringify(sigInfo.fixture));
  await page.waitForTimeout(100);
  await page.click('#x-menu-video [data-twgif-menu="video"]');
  await page.waitForSelector('[data-twgif-quality-picker] [data-twgif-quality="0"]', { state: 'visible', timeout: 3000 });
  const picker1 = await page.evaluate(() => ({
    text: document.querySelector('[data-twgif-quality-panel]').innerText.replace(/\n+/g, ' | '),
    count: document.querySelectorAll('[data-twgif-quality]').length,
    best: document.querySelector('[data-twgif-quality="0"]').hasAttribute('data-twgif-quality-best'),
    firstSizeText: document.querySelector('[data-twgif-quality="0"]').innerText,
  }));
  console.log('quality picker:', JSON.stringify(picker1));
  assert(picker1.count === 2 && picker1.best, '普通视频应弹出画质面板并置顶最高画质，实际: ' + JSON.stringify(picker1));
  assert(/720p/.test(picker1.firstSizeText) && /1280×720/.test(picker1.firstSizeText) &&
    /2\.2 Mbps/.test(picker1.firstSizeText) && /预计约 2\.1 MB/.test(picker1.firstSizeText),
    '最高画质项应显示分辨率、码率和预计体积，实际: ' + picker1.firstSizeText);
  const dl1p = page.waitForEvent('download', { timeout: 8000 });
  await page.click('[data-twgif-quality="0"]');
  const dl1 = await dl1p;
  await dl1.saveAs(path.join(os.tmpdir(), 'twgif-prefetch-1.mp4'));
  const card1 = await waitCardDone(page, 'plainuser_4444444444444444444.mp4');
  assert(card1.state === 'done', '预解析后点击保存视频应成功');
  apis = await gmApiCalls(page);
  assert(apis.length === 1, '点击后应复用右键预解析缓存，不应重复请求 tweet-result，实际次数 ' + apis.length);
  let vids = await gmVideoCalls(page);
  assert(vids.length === 1 && vids[0].url.endsWith('/high.mp4'), '应只下载一次最高码率 mp4，实际: ' + JSON.stringify(vids));
  console.log('1) 右键预解析 + 点击复用: PASS');
  await clearCards(page);

  // 1b) 画质面板取消不建任务；选低画质时下载对应变体
  await page.evaluate(() => {
    window.__twgif.clearCaches();
    window.__resetMock({ gm: { defaultVideo: { delay: 10 } } });
  });
  const before1b = downloads.length;
  await page.keyboard.press('Escape');
  await page.mouse.click(px, py, { button: 'right' });
  await page.waitForSelector('#x-menu-video [data-twgif-menu="video"]', { state: 'visible', timeout: 3000 });
  await page.waitForTimeout(80);
  await page.click('#x-menu-video [data-twgif-menu="video"]');
  await page.waitForSelector('[data-twgif-quality-picker]', { state: 'visible', timeout: 3000 });
  await page.click('[data-twgif-quality-cancel]');
  await page.waitForTimeout(120);
  const cancelState = await page.evaluate(() => ({
    picker: !!document.querySelector('[data-twgif-quality-picker]'),
    jobs: document.querySelectorAll('[data-twgif-job]').length,
  }));
  assert(!cancelState.picker && cancelState.jobs === 0, '取消画质面板不应保留面板或创建任务，实际: ' + JSON.stringify(cancelState));
  assert(downloads.length === before1b, '取消画质面板不应触发下载');

  await page.mouse.click(px, py, { button: 'right' });
  await page.waitForSelector('#x-menu-video [data-twgif-menu="video"]', { state: 'visible', timeout: 3000 });
  await page.waitForTimeout(80);
  await page.click('#x-menu-video [data-twgif-menu="video"]');
  await page.waitForSelector('[data-twgif-quality="1"]', { state: 'visible', timeout: 3000 });
  const lowText = await page.evaluate(() => document.querySelector('[data-twgif-quality="1"]').innerText.replace(/\n+/g, ' | '));
  assert(/270p/.test(lowText) && /480×270/.test(lowText) && /预计约 195 KB/.test(lowText),
    '低画质项应显示对应分辨率和预计体积，实际: ' + lowText);
  const dlLowP = page.waitForEvent('download', { timeout: 8000 });
  await page.click('[data-twgif-quality="1"]');
  const dlLow = await dlLowP;
  const outLow = path.join(os.tmpdir(), 'twgif-prefetch-low.mp4');
  await dlLow.saveAs(outLow);
  const cardLow = await waitCardDone(page, 'plainuser_4444444444444444444.mp4');
  assert(cardLow.state === 'done' && fs.readFileSync(outLow).equals(SAMPLE_MP4), '选择低画质应下载对应变体并保存成功');
  const lowCalls = await gmVideoCalls(page);
  assert(lowCalls.some(c => c.url.endsWith('/480x270/low.mp4')), '选择低画质应请求 low 变体，实际: ' + JSON.stringify(lowCalls));
  fs.unlinkSync(outLow);
  console.log('1b) 画质面板取消 / 选择低画质与预计体积: PASS');
  await clearCards(page);

  // 2) 悬停预下载 + 点击接管：同一 URL 只请求一次
  await page.evaluate(() => {
    window.__twgif.clearCaches();
    window.__resetMock({ gm: { defaultVideo: { delay: 90, chunks: 4, chunkDelay: 70 } } });
  });
  await openMenuOn(page, '#video-a', '#x-menu', '#x-menu [data-twgif-menu="1"]');
  const itemBox = await page.locator('#x-menu [data-twgif-menu="1"]').boundingBox();
  await page.mouse.move(itemBox.x + itemBox.width / 2, itemBox.y + itemBox.height / 2);
  await page.waitForTimeout(120);
  vids = await gmVideoCalls(page);
  assert(vids.length === 1 && vids[0].url === DIRECT, '悬停保存项应立即预下载直链 mp4，实际: ' + JSON.stringify(vids));
  const dl2p = page.waitForEvent('download', { timeout: 8000 });
  await page.mouse.click(itemBox.x + itemBox.width / 2, itemBox.y + itemBox.height / 2);
  const dl2 = await dl2p;
  const out2 = path.join(os.tmpdir(), 'twgif-prefetch-2.gif');
  await dl2.saveAs(out2);
  const card2 = await waitCardDone(page, 'tctm52_2133203457381384649.gif');
  assert(card2.state === 'done' && /已(保存|复制)/.test(card2.text), '悬停预下载后点击应完成 GIF 任务，实际: ' + JSON.stringify(card2));
  vids = await gmVideoCalls(page);
  assert(vids.length === 1, '悬停 + 点击不应重复下载视频，实际: ' + JSON.stringify(vids));
  assert(fs.readFileSync(out2).length > 0, '应产出 GIF 文件');
  if (fs.existsSync(out2)) fs.unlinkSync(out2);
  console.log('2) 悬停预下载 + 点击接管去重: PASS');
  await clearCards(page);

  // 3) 未点击关闭菜单（Escape）：中止进行中的预下载，不建任务、不报错、不留缓存
  const before3 = downloads.length;
  const jobsBefore3 = await page.evaluate(() => document.querySelectorAll('[data-twgif-job]').length);
  await page.evaluate(() => {
    window.__twgif.clearCaches();
    window.__resetMock({ gm: { defaultVideo: { delay: 30, chunks: 20, chunkDelay: 100 } } });
  });
  await openMenuOn(page, '#video-a', '#x-menu', '#x-menu [data-twgif-menu="1"]');
  const ib3 = await page.locator('#x-menu [data-twgif-menu="1"]').boundingBox();
  await page.mouse.move(ib3.x + ib3.width / 2, ib3.y + ib3.height / 2);
  await page.waitForTimeout(70);
  vids = await gmVideoCalls(page);
  assert(vids.length === 1 && !vids[0].aborted, '悬停应已开始下载');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(80);
  vids = await gmVideoCalls(page);
  assert(vids[0].aborted === true, 'Escape 关闭菜单应中止未接管的预下载');
  const state3 = await page.evaluate(() => ({
    jobs: document.querySelectorAll('[data-twgif-job]').length,
    notice: document.querySelectorAll('#twgif-toast').length,
    cache: window.__twgif.cacheSizes(),
  }));
  assert(state3.jobs === jobsBefore3, '未点击关闭菜单不应创建任务卡，实际: ' + JSON.stringify(state3));
  assert(state3.cache.download === 0, '被中止的预下载不应留在缓存中，实际: ' + JSON.stringify(state3.cache));
  assert(downloads.length === before3, '未点击关闭菜单不应触发文件下载');
  console.log('3) 关闭菜单取消未接管预下载: PASS');

  // 4) 页面 fetch 优先：x.com 环境优先走页面流式 fetch，不发 GM 下载请求
  await clearCards(page);
  await page.evaluate(url => {
    window.__twgif.clearCaches();
    window.__resetMock({
      gm: { urls: { [url]: { failBefore: 2, failStatus: 403, delay: 10 } } },
      pageFetch: { status: 200, chunks: 3 },
    });
  }, DIRECT);
  await openMenuOn(page, '#video-a', '#x-menu', '#x-menu [data-twgif-menu="1"]');
  const dl4p = page.waitForEvent('download', { timeout: 8000 });
  await page.click('#x-menu [data-twgif-menu="1"]');
  const dl4 = await dl4p;
  const out4 = path.join(os.tmpdir(), 'twgif-prefetch-4.gif');
  await dl4.saveAs(out4);
  const card4 = await waitCardDone(page, 'tctm52_2133203457381384649.gif');
  assert(card4.state === 'done' && /已(保存|复制)/.test(card4.text), '页面 fetch 优先应成功，实际: ' + JSON.stringify(card4));
  vids = await gmVideoCalls(page);
  assert(vids.length === 0, '页面 fetch 成功时不应再发 GM 视频请求，实际: ' + JSON.stringify(vids));
  const pf4 = await page.evaluate(() => window.__pageFetchCalls.slice());
  assert(pf4.length === 1 && pf4[0].url === DIRECT, '应走页面 fetch 且只请求一次，实际: ' + JSON.stringify(pf4));
  if (fs.existsSync(out4)) fs.unlinkSync(out4);
  console.log('4) 页面 fetch 优先: PASS');

  // 4b) 页面 fetch 失败（403）→ GM 下载 → 403 重试（Referer）成功
  await clearCards(page);
  await page.evaluate(url => {
    window.__twgif.clearCaches();
    window.__resetMock({
      gm: { urls: { [url]: { failBefore: 1, failStatus: 403, delay: 8 } } },
      pageFetch: { status: 403 },
    });
  }, DIRECT);
  await openMenuOn(page, '#video-a', '#x-menu', '#x-menu [data-twgif-menu="1"]');
  const dl4bp = page.waitForEvent('download', { timeout: 10000 });
  await page.click('#x-menu [data-twgif-menu="1"]');
  const dl4b = await dl4bp;
  const out4b = path.join(os.tmpdir(), 'twgif-prefetch-4b.gif');
  await dl4b.saveAs(out4b);
  const card4b = await waitCardDone(page, 'tctm52_2133203457381384649.gif');
  assert(card4b.state === 'done' && /已(保存|复制)/.test(card4b.text), '页面 fetch 失败后 GM 重试应成功，实际: ' + JSON.stringify(card4b));
  vids = await gmVideoCalls(page);
  assert(vids.length === 2 && vids[1].referer === 'https://x.com/', 'GM 403 应带 Referer 重试 1 次，实际: ' + JSON.stringify(vids));
  const pf4b = await page.evaluate(() => window.__pageFetchCalls.slice());
  assert(pf4b.length >= 1 && pf4b[0].url === DIRECT, '应先尝试过页面 fetch，实际: ' + JSON.stringify(pf4b));
  if (fs.existsSync(out4b)) fs.unlinkSync(out4b);
  console.log('4b) 页面 fetch 失败回退 GM + 403 Referer 重试: PASS');

  // 5) 403 全部失败：失败不缓存；悬停预取静默失败，点击时重新下载成功
  await page.waitForTimeout(200);
  await clearCards(page);
  await page.evaluate(url => {
    window.__twgif.clearCaches();
    window.__resetMock({
      gm: { urls: { [url]: { failBefore: 2, failStatus: 403, delay: 8 } } },
    });
  }, DIRECT);
  await openMenuOn(page, '#video-a', '#x-menu', '#x-menu [data-twgif-menu="1"]');
  const ib5 = await page.locator('#x-menu [data-twgif-menu="1"]').boundingBox();
  await page.mouse.move(ib5.x + ib5.width / 2, ib5.y + ib5.height / 2);
  await page.waitForTimeout(650); // 等待两次 GM 403 + 重试间隔结束
  let state5 = await page.evaluate(() => ({ jobs: document.querySelectorAll('[data-twgif-job]').length, cache: window.__twgif.cacheSizes(), calls: window.__gmCalls.length }));
  assert(state5.jobs === 0, '预取失败不应弹任务/错误提示: ' + JSON.stringify(state5));
  assert(state5.calls === 2, '预取失败应只发两次 GM 尝试，实际: ' + JSON.stringify(state5));
  assert(state5.cache.download === 0, '预取失败不应留缓存: ' + JSON.stringify(state5.cache));
  vids = await gmVideoCalls(page);
  assert(vids.length === 2 && vids.every(v => v.aborted === true || v.url === DIRECT), '失败前应有两次 GM 尝试，实际: ' + JSON.stringify(vids));
  const dl5p = page.waitForEvent('download', { timeout: 8000 });
  await page.mouse.click(ib5.x + ib5.width / 2, ib5.y + ib5.height / 2);
  const dl5 = await dl5p;
  const out5 = path.join(os.tmpdir(), 'twgif-prefetch-5.gif');
  await dl5.saveAs(out5);
  const card5 = await waitCardDone(page, 'tctm52_2133203457381384649.gif');
  assert(card5.state === 'done' && /已(保存|复制)/.test(card5.text), '预取失败后点击应重新下载成功，实际: ' + JSON.stringify(card5));
  vids = await gmVideoCalls(page);
  assert(vids.length === 3, '点击应再发起一次新请求（失败不缓存），实际: ' + JSON.stringify(vids));
  if (fs.existsSync(out5)) fs.unlinkSync(out5);
  console.log('5) 403 预取失败不缓存 + 点击重试成功: PASS');

  // 6) 下载缓存复用：同推文第二次保存视频不再下载
  await clearCards(page);
  await page.evaluate(() => {
    window.__twgif.clearCaches();
    window.__resetMock({ gm: { defaultVideo: { delay: 15 } } });
  });
  const dl6ap = page.waitForEvent('download', { timeout: 8000 });
  await page.evaluate(url => window.__twgif.runVideoJob({ id: '9001', author: 'cacheuser', videoURL: url }), DIRECT);
  await (await dl6ap).saveAs(path.join(os.tmpdir(), 'twgif-prefetch-6a.mp4'));
  await waitCardDone(page, 'cacheuser_9001.mp4');
  vids = await gmVideoCalls(page);
  assert(vids.length === 1, '首次保存视频应下载一次');
  const dl6bp = page.waitForEvent('download', { timeout: 8000 });
  await page.evaluate(url => window.__twgif.runVideoJob({ id: '9002', author: 'cacheuser', videoURL: url }), DIRECT);
  await (await dl6bp).saveAs(path.join(os.tmpdir(), 'twgif-prefetch-6b.mp4'));
  await waitCardDone(page, 'cacheuser_9002.mp4');
  vids = await gmVideoCalls(page);
  assert(vids.length === 1, '1 分钟内重复保存同 URL 应复用缓存、不再下载，实际次数 ' + vids.length);
  console.log('6) 下载缓存复用: PASS');

  // 7) 并发同 URL 去重：两个任务只下载一次
  await clearCards(page);
  await page.evaluate(() => {
    window.__twgif.clearCaches();
    window.__resetMock({ gm: { defaultVideo: { delay: 60, chunks: 4, chunkDelay: 20 } } });
  });
  const dl7aps = [];
  const onDl7 = d => dl7aps.push(d);
  page.on('download', onDl7);
  await page.evaluate(url => {
    window.__twgif.runVideoJob({ id: '9101', author: 'concuser', videoURL: url });
    window.__twgif.runVideoJob({ id: '9102', author: 'concuser', videoURL: url });
  }, DIRECT);
  await page.waitForFunction(() => document.querySelectorAll('[data-twgif-job][data-state="done"]').length >= 2, null, { timeout: 8000 });
  await page.waitForTimeout(300);
  page.off('download', onDl7);
  assert(dl7aps.length === 2, '两个并发任务都应产出下载，实际 ' + dl7aps.length);
  for (let i = 0; i < dl7aps.length; i++) {
    const p = path.join(os.tmpdir(), 'twgif-prefetch-7-' + i + '.mp4');
    await dl7aps[i].saveAs(p);
    assert(fs.readFileSync(p).equals(SAMPLE_MP4), '并发复用缓存产出的 mp4 应逐字节一致');
    fs.unlinkSync(p);
  }
  vids = await gmVideoCalls(page);
  assert(vids.length === 1, '并发同 URL 任务应共用一次下载，实际 ' + vids.length);
  console.log('7) 并发同 URL 下载去重: PASS');

  // 8) GIF 转码超过 maxMB 早停：进度超限立即 abort，不等待完整下载
  await clearCards(page);
  await page.evaluate(() => {
    window.__twgif.clearCaches();
    window.__resetMock({ gm: { defaultVideo: { delay: 10, chunks: 20, chunkDelay: 60 } } });
    window.__twgif.cfg.maxMB = 0.001;
  });
  const before8 = downloads.length;
  await page.evaluate(url => window.__twgif.runGifJob({ id: '9201', author: 'bigu', videoURL: url }), DIRECT);
  const card8 = await waitCardDone(page, 'GIF 转码视频超过');
  await page.waitForTimeout(80);
  vids = await gmVideoCalls(page);
  assert(card8.state === 'failed' && card8.type === 'gif' &&
    /^生成失败：GIF 转码视频超过 0\.001MB 限制$/.test(card8.text),
    'GIF 超限提示应正确，实际: ' + JSON.stringify(card8));
  assert(vids.length === 1 && vids[0].aborted === true, 'GIF 进度超过 maxMB 应立即 abort 下载，实际: ' + JSON.stringify(vids));
  assert(downloads.length === before8, 'GIF 超限早停不应触发文件下载');
  await page.evaluate(() => { window.__twgif.cfg.maxMB = 80; });
  console.log('8) GIF 超过 maxMB 早停 abort: PASS');

  // 9) 解析失败不缓存：右键预解析 403 后点击仍会重试解析并报错
  await clearCards(page);
  await page.evaluate(() => {
    window.__twgif.clearCaches();
    window.__resetMock({ gm: { apiStatus: 403, apiDelay: 10, defaultVideo: { delay: 5 } } });
  });
  await page.keyboard.press('Escape');
  await page.mouse.click(px, py, { button: 'right' });
  await page.waitForSelector('#x-menu-video [data-twgif-menu="video"]', { state: 'visible', timeout: 3000 });
  await page.waitForTimeout(60);
  const apis9a = await gmApiCalls(page);
  assert(apis9a.length === 1, '右键应预解析一次，实际 ' + apis9a.length);
  await page.click('#x-menu-video [data-twgif-menu="video"]');
  await page.waitForFunction(() => {
    const t = document.querySelector('#twgif-toast');
    return !!t && getComputedStyle(t).display !== 'none' && /推文接口返回 403/.test(t.innerText);
  }, undefined, { timeout: 5000 });
  const notice9 = await page.evaluate(() => ({
    text: document.querySelector('#twgif-toast').innerText.replace(/\n+/g, ' | '),
    picker: !!document.querySelector('[data-twgif-quality-picker]'),
  }));
  assert(/保存失败：推文接口返回 403/.test(notice9.text) && !notice9.picker,
    '解析 403 应失败并提示且不弹出画质面板，实际: ' + JSON.stringify(notice9));
  const apis9b = await gmApiCalls(page);
  assert(apis9b.length >= 2, '失败结果不应长期缓存，点击后应重新请求解析，实际总次数 ' + apis9b.length);
  console.log('9) 解析失败不缓存: PASS');

  // 10) 下载缓存上限：最多保留 3 个已完成条目，最旧的被淘汰
  await clearCards(page);
  await page.evaluate(() => {
    window.__twgif.clearCaches();
    window.__resetMock({ gm: { defaultVideo: { delay: 5 } } });
  });
  const lruUrls = [
    DIRECT,
    'https://video.twimg.com/ext_tw_video/test/a.mp4',
    'https://video.twimg.com/ext_tw_video/test/b.mp4',
    'https://video.twimg.com/ext_tw_video/test/c.mp4',
  ];
  for (let i = 0; i < lruUrls.length; i++) {
    const dlp = page.waitForEvent('download', { timeout: 8000 });
    await page.evaluate(([url, idx]) => window.__twgif.runVideoJob({ id: '930' + idx, author: 'lru', videoURL: url }), [lruUrls[i], i]);
    const dl = await dlp;
    const p = path.join(os.tmpdir(), 'twgif-prefetch-10-' + i + '.mp4');
    await dl.saveAs(p);
    await waitCardDone(page, 'lru_930' + i + '.mp4');
    fs.unlinkSync(p);
  }
  const lruState = await page.evaluate(urls => ({
    size: window.__twgif.cacheSizes().download,
    first: window.__twgif.downloadEntryState(urls[0]),
    last: window.__twgif.downloadEntryState(urls[3]),
  }), lruUrls);
  assert(lruState.size <= 3 && lruState.first === null && lruState.last && lruState.last.status === 'done',
    '下载缓存应限制最多 3 条并淘汰最旧条目，实际: ' + JSON.stringify(lruState));
  console.log('10) 下载缓存 LRU 上限: PASS');

  // 11) 缺少时长显示“体积未知”；单一变体不弹画质面板直接下载
  await clearCards(page);
  await page.evaluate(() => {
    window.__twgif.clearCaches();
    window.__resetMock({ gm: { durationMs: 0, defaultVideo: { delay: 5 } } });
  });
  await page.keyboard.press('Escape');
  await page.mouse.click(px, py, { button: 'right' });
  await page.waitForSelector('#x-menu-video [data-twgif-menu="video"]', { state: 'visible', timeout: 3000 });
  await page.waitForTimeout(60);
  await page.click('#x-menu-video [data-twgif-menu="video"]');
  await page.waitForSelector('[data-twgif-quality="0"]', { state: 'visible', timeout: 3000 });
  const missingSize = await page.evaluate(() => document.querySelector('[data-twgif-quality-panel]').innerText);
  assert(!/预计约/.test(missingSize) && (missingSize.match(/体积未知/g) || []).length === 2,
    '缺少时长时画质面板应显示“体积未知”，实际: ' + missingSize.replace(/\n+/g, ' | '));
  await page.click('[data-twgif-quality-cancel]');

  await page.evaluate(() => {
    window.__twgif.clearCaches();
    window.__resetMock({
      gm: {
        variants: [
          { content_type: 'video/mp4', url: 'https://video.twimg.com/ext_tw_video/test/1280x720/only.mp4', bitrate: 2176000 },
        ],
        defaultVideo: { delay: 5 },
      },
    });
  });
  await page.keyboard.press('Escape');
  await page.mouse.click(px, py, { button: 'right' });
  await page.waitForSelector('#x-menu-video [data-twgif-menu="video"]', { state: 'visible', timeout: 3000 });
  await page.waitForTimeout(60);
  const onlyDlP = page.waitForEvent('download', { timeout: 8000 });
  await page.click('#x-menu-video [data-twgif-menu="video"]');
  const onlyDl = await onlyDlP;
  const onlyPickerSeen = await page.evaluate(() => !!document.querySelector('[data-twgif-quality-picker]'));
  const outOnly = path.join(os.tmpdir(), 'twgif-prefetch-only.mp4');
  await onlyDl.saveAs(outOnly);
  const cardOnly = await waitCardDone(page, 'plainuser_4444444444444444444.mp4');
  const onlyCalls = await gmVideoCalls(page);
  assert(!onlyPickerSeen && cardOnly.state === 'done' && fs.readFileSync(outOnly).equals(SAMPLE_MP4) &&
    onlyCalls.some(c => c.url.endsWith('/only.mp4')),
    '单一 mp4 变体应跳过画质面板直接下载，实际: ' + JSON.stringify({ onlyPickerSeen, cardOnly, onlyCalls }));
  fs.unlinkSync(outOnly);
  console.log('11) 体积未知回退 + 单变体免弹窗: PASS');

  // 12) unified_card 视频卡片（mediaDetails 为空，变体在 card.binding_values.unified_card）仍可解析并弹画质面板
  await clearCards(page);
  const CARD_VARIANTS = [
    { bitrate: 832000, content_type: 'video/mp4', url: 'https://video.twimg.com/amplify_video/2132386892780077056/vid/avc1/640x360/2W3kTNlmbNLj6hNb.mp4?tag=14' },
    { bitrate: 288000, content_type: 'video/mp4', url: 'https://video.twimg.com/amplify_video/2132386892780077056/vid/avc1/480x270/6tNYiNbaAhgy34MW.mp4?tag=14' },
    { bitrate: 2176000, content_type: 'video/mp4', url: 'https://video.twimg.com/amplify_video/2132386892780077056/vid/avc1/1280x720/E8WR13BffP-IS2b-.mp4?tag=14' },
    { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/amplify_video/2132386892780077056/pl/RO6NL9Ft-R8f67TX.m3u8?tag=14' },
  ];
  await page.evaluate(variants => {
    window.__twgif.clearCaches();
    window.__resetMock({ gm: { unifiedCard: true, durationMs: 30046, variants, defaultVideo: { delay: 5 } } });
  }, CARD_VARIANTS);
  const cardInfo = await page.evaluate(() => window.__twgif.resolveMediaInfo('2132488895489245556'));
  assert(cardInfo.variants.length === 3 && cardInfo.variantDetails.length === 3 &&
    cardInfo.url.includes('/1280x720/E8WR13BffP-IS2b-.mp4') &&
    cardInfo.variantDetails[0].quality === '720p' &&
    cardInfo.variantDetails[0].width === 1280 && cardInfo.variantDetails[0].height === 720 &&
    cardInfo.variantDetails[0].durationMs === 30046 &&
    Math.round(cardInfo.variantDetails[0].sizeBytes / 1048576 * 10) === 78,
    'unified_card 视频卡片应解析出 3 个 mp4 变体并按码率排序，实际: ' + JSON.stringify(cardInfo));
  await page.keyboard.press('Escape');
  await page.mouse.click(px, py, { button: 'right' });
  await page.waitForSelector('#x-menu-video [data-twgif-menu="video"]', { state: 'visible', timeout: 3000 });
  await page.waitForTimeout(60);
  await page.click('#x-menu-video [data-twgif-menu="video"]');
  await page.waitForSelector('[data-twgif-quality="0"]', { state: 'visible', timeout: 3000 });
  const cardPicker = await page.evaluate(() => ({
    count: document.querySelectorAll('[data-twgif-quality]').length,
    first: document.querySelector('[data-twgif-quality="0"]').innerText.replace(/\n+/g, ' | '),
  }));
  assert(cardPicker.count === 3 && /720p/.test(cardPicker.first) && /1280×720/.test(cardPicker.first) &&
    /2\.2 Mbps/.test(cardPicker.first) && /预计约 7\.8 MB/.test(cardPicker.first),
    'unified_card 视频应弹出画质面板并显示最高画质信息，实际: ' + JSON.stringify(cardPicker));
  await page.click('[data-twgif-quality-cancel]');
  console.log('12) unified_card 视频卡片解析 + 画质面板: PASS');

  // 13) 默认画质：ask 弹窗 / best 直接最高 / 480 直接低档且不弹窗；非法值回退 ask
  await clearCards(page);
  const qualityApi = await page.evaluate(() => {
    const tg = window.__twgif;
    const mk = (q, w, h) => ({ quality: q, width: w, height: h });
    const list = [mk('1080p', 1920, 1080), mk('720p', 1280, 720), mk('480p', 854, 480)];
    return {
      hasMenuCommand: typeof window.__menuCommands['设置默认视频画质'],
      defaultPref: tg.getVideoQuality(),
      invalid: tg.setVideoQuality('bogus'),
      pick720: tg.pickVariantByPreference(list, '720').quality,
      pick1080: tg.pickVariantByPreference(list, '1080').quality,
      pick480: tg.pickVariantByPreference(list, '480').quality,
      pickBest: tg.pickVariantByPreference(list, 'best').quality,
      pickLowest: tg.pickVariantByPreference(list, 'lowest').quality,
      pickFallback: tg.pickVariantByPreference(list.slice(0, 2), '480').quality,
    };
  });
  assert(qualityApi.hasMenuCommand === 'function' && qualityApi.defaultPref === 'ask' && qualityApi.invalid === 'ask',
    '默认画质应为 ask 并提供菜单命令，非法值回退 ask，实际: ' + JSON.stringify(qualityApi));
  assert(qualityApi.pick720 === '720p' && qualityApi.pick1080 === '1080p' && qualityApi.pick480 === '480p' &&
    qualityApi.pickBest === '1080p' && qualityApi.pickLowest === '480p' && qualityApi.pickFallback === '720p',
    '默认画质选档逻辑不正确，实际: ' + JSON.stringify(qualityApi));

  // best：直接下载最高画质，不弹窗
  await page.evaluate(() => {
    window.__twgif.clearCaches();
    window.__resetMock({ gm: { defaultVideo: { delay: 5 } } });
    window.__twgif.setVideoQuality('best');
  });
  await page.keyboard.press('Escape');
  await page.mouse.click(px, py, { button: 'right' });
  await page.waitForSelector('#x-menu-video [data-twgif-menu="video"]', { state: 'visible', timeout: 3000 });
  await page.waitForTimeout(80);
  const bestDlP = page.waitForEvent('download', { timeout: 8000 });
  await page.evaluate(() => document.querySelector('#x-menu-video [data-twgif-menu="video"]').click());
  const bestDl = await bestDlP;
  const bestPickerSeen = await page.evaluate(() => !!document.querySelector('[data-twgif-quality-picker]'));
  const outBest = path.join(os.tmpdir(), 'twgif-prefetch-best.mp4');
  await bestDl.saveAs(outBest);
  const cardBest = await waitCardDone(page, 'plainuser_4444444444444444444.mp4');
  const bestCalls = await gmVideoCalls(page);
  assert(!bestPickerSeen && cardBest.state === 'done' && fs.readFileSync(outBest).equals(SAMPLE_MP4) &&
    bestCalls.length === 1 && bestCalls[0].url.endsWith('/1280x720/high.mp4'),
    '默认最高画质应直接下载 high 且不弹窗，实际: ' + JSON.stringify({ bestPickerSeen, cardBest, bestCalls }));
  fs.unlinkSync(outBest);

  // 480p：直接下载 480×270 变体，不弹窗
  await clearCards(page);
  await page.evaluate(() => {
    window.__twgif.clearCaches();
    window.__resetMock({ gm: { defaultVideo: { delay: 5 } } });
    window.__twgif.setVideoQuality('480');
  });
  await page.keyboard.press('Escape');
  await page.mouse.click(px, py, { button: 'right' });
  await page.waitForSelector('#x-menu-video [data-twgif-menu="video"]', { state: 'visible', timeout: 3000 });
  await page.waitForTimeout(80);
  const lowDefP = page.waitForEvent('download', { timeout: 8000 });
  await page.evaluate(() => document.querySelector('#x-menu-video [data-twgif-menu="video"]').click());
  const lowDefDl = await lowDefP;
  const lowPickerSeen = await page.evaluate(() => !!document.querySelector('[data-twgif-quality-picker]'));
  const outLowDef = path.join(os.tmpdir(), 'twgif-prefetch-lowdef.mp4');
  await lowDefDl.saveAs(outLowDef);
  const cardLowDef = await waitCardDone(page, 'plainuser_4444444444444444444.mp4');
  const lowDefCalls = await gmVideoCalls(page);
  assert(!lowPickerSeen && cardLowDef.state === 'done' && fs.readFileSync(outLowDef).equals(SAMPLE_MP4) &&
    lowDefCalls.length === 1 && lowDefCalls[0].url.endsWith('/480x270/low.mp4'),
    '默认 480p 应直接下载 480×270 变体且不弹窗，实际: ' + JSON.stringify({ lowPickerSeen, cardLowDef, lowDefCalls }));
  fs.unlinkSync(outLowDef);
  await page.evaluate(() => window.__twgif.setVideoQuality('ask'));
  console.log('13) 默认画质设置（best / 480p 免弹窗）: PASS');

  await browser.close().catch(() => {});
  server.close();
  console.log('\nprefetch-test: all passed');
  process.exit(0);
})().catch(err => {
  console.error(err);
  process.exit(1);
});
