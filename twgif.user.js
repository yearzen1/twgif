// ==UserScript==
// @name         X 推文转 GIF
// @namespace    https://github.com/yearzen1/twgif
// @version      0.10.0
// @description  在 X 的推文图片/GIF/视频右键菜单里添加“保存图片”“保存 GIF 图片”和“保存视频”：图片/GIF 默认写入剪贴板（可选择保存文件），视频直接保存 mp4
// @author       yearzen1
// @license      MIT
// @match        https://x.com/*
// @match        https://twitter.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_setClipboard
// @grant        unsafeWindow
// @connect      cdn.syndication.twimg.com
// @connect      video.twimg.com
// @connect      pbs.twimg.com
// @run-at       document-idle
// ==/UserScript==

// MIT License
// Copyright (c) 2026 yearzen1
// 完整许可证文本见同目录 LICENSE 文件。允许免费使用、复制、修改、合并、发布、分发、再许可及销售本软件副本，需保留版权与许可声明。

(function () {
  'use strict';

  const DEFAULTS = { width: 480, fps: 12, maxSeconds: 10, maxMB: 80 };
  let cfg = Object.assign({}, DEFAULTS, GM_getValue('twgif.config', {}));
  // 剪贴板自动复制默认开启；保存 GIF 文件默认关闭（只进剪贴板，不下载文件）
  const storedCopy = GM_getValue('twgif.copy', null);
  const copyCfg = { enabled: !storedCopy || storedCopy.enabled !== false };
  const storedSave = GM_getValue('twgif.save', null);
  const saveCfg = { enabled: !!(storedSave && storedSave.enabled === true) };
  const storedImageSave = GM_getValue('twgif.imageSave', null);
  const imageSaveCfg = { enabled: !!(storedImageSave && storedImageSave.enabled === true) };
  const VIDEO_QUALITY_MODES = {
    ask: '每次询问',
    best: '最高画质',
    '1080': '1080p',
    '720': '720p',
    '480': '480p',
    lowest: '最低画质',
  };
  let videoQualityPref = (() => {
    const stored = GM_getValue('twgif.videoQuality', 'ask');
    return Object.prototype.hasOwnProperty.call(VIDEO_QUALITY_MODES, stored) ? stored : 'ask';
  })();

  /* ==================== GIF 编码器 ==================== */

  // 中位切分量化，返回最多 maxColors 个 [r,g,b]
  function quantize(samples, maxColors) {
    if (!samples.length) return [[0, 0, 0]];

    // 缓存每个色盒的通道跨度，只在切出子盒时重算；结果与每轮全量重扫一致
    const boxRanges = box => {
      let minR = 255, minG = 255, minB = 255, maxR = 0, maxG = 0, maxB = 0;
      for (const p of box) {
        if (p[0] < minR) minR = p[0];
        if (p[0] > maxR) maxR = p[0];
        if (p[1] < minG) minG = p[1];
        if (p[1] > maxG) maxG = p[1];
        if (p[2] < minB) minB = p[2];
        if (p[2] > maxB) maxB = p[2];
      }
      return [maxR - minR, maxG - minG, maxB - minB];
    };

    const boxes = [{ items: samples.slice(), ranges: boxRanges(samples) }];

    while (boxes.length < maxColors) {
      let bestIdx = -1, bestRange = -1, bestCh = 0;

      for (let i = 0; i < boxes.length; i++) {
        const box = boxes[i];
        if (box.items.length < 2) continue;
        const range = box.ranges;
        for (let c = 0; c < 3; c++) {
          if (range[c] > bestRange) { bestRange = range[c]; bestIdx = i; bestCh = c; }
        }
      }

      if (bestIdx < 0 || bestRange <= 0) break;

      const items = boxes[bestIdx].items;
      items.sort((a, b) => a[bestCh] - b[bestCh]);
      const mid = items.length >> 1;
      const left = items.slice(0, mid);
      const right = items.slice(mid);
      boxes.splice(bestIdx, 1,
        { items: left, ranges: boxRanges(left) },
        { items: right, ranges: boxRanges(right) });
    }

    return boxes.filter(b => b.items.length).map(({ items: box }) => {
      let r = 0, g = 0, b = 0;
      for (const p of box) { r += p[0]; g += p[1]; b += p[2]; }
      return [Math.round(r / box.length), Math.round(g / box.length), Math.round(b / box.length)];
    }).slice(0, maxColors);
  }

  // 最近色映射：5bit/通道缓存；map 供逐像素调用，cache/remap 供热循环内联查表
  function makeMapper(palette) {
    const cache = new Int16Array(32768).fill(-1);
    const len = palette.length;

    function remap(r, g, b) {
      let best = 0, bestD = Infinity;
      for (let i = 0; i < len; i++) {
        const p = palette[i];
        const dr = r - p[0], dg = g - p[1], db = b - p[2];
        const d = dr * dr * 0.299 + dg * dg * 0.587 + db * db * 0.114;
        if (d < bestD) { bestD = d; best = i; }
      }
      return best;
    }

    function map(r, g, b) {
      const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
      let idx = cache[key];
      if (idx >= 0) return idx;
      idx = remap(r, g, b);
      cache[key] = idx;
      return idx;
    }
    map.cache = cache;
    map.remap = remap;
    return map;
  }

  // 可复用的 LZW 哈希表（编码同步执行，不会重入）；16384 槽对应最多 4096 个词条
  const LZW_HASH_SIZE = 16384;
  const LZW_HASH_MASK = LZW_HASH_SIZE - 1;
  const lzwKeys = new Int32Array(LZW_HASH_SIZE);
  const lzwVals = new Int32Array(LZW_HASH_SIZE);

  // GIF LZW 编码，返回原始字节（Uint8Array）
  function lzwEncode(indices, minCodeSize) {
    const clear = 1 << minCodeSize;
    const eoi = clear + 1;
    let codeSize = minCodeSize + 1;
    let next = eoi + 1;
    lzwKeys.fill(-1);

    const out = new Uint8Array(indices.length * 2 + 4096);
    let pos = 0, acc = 0, accBits = 0;

    function emit(code) {
      acc |= code << accBits;
      accBits += codeSize;
      while (accBits >= 8) {
        out[pos++] = acc & 0xff;
        acc >>>= 8;
        accBits -= 8;
      }
    }

    emit(clear);

    let prefix = indices[0];
    for (let i = 1; i < indices.length; i++) {
      const k = indices[i];
      const key = (prefix << 8) | k;
      let h = (key ^ (key >> 10)) & LZW_HASH_MASK;

      for (;;) {
        const tk = lzwKeys[h];
        if (tk === key) { prefix = lzwVals[h]; break; }
        if (tk === -1) {
          emit(prefix);

          if (next === 4096) {
            emit(clear);
            lzwKeys.fill(-1);
            next = eoi + 1;
            codeSize = minCodeSize + 1;
          } else {
            if (next >= (1 << codeSize)) codeSize++;
            lzwKeys[h] = key;
            lzwVals[h] = next++;
          }
          prefix = k;
          break;
        }
        h = (h + 1) & LZW_HASH_MASK;
      }
    }

    emit(prefix);
    emit(eoi);
    if (accBits > 0) out[pos++] = acc & 0xff;
    return out.subarray(0, pos);
  }

  class GifWriter {
    constructor(width, height, palette) {
      this.width = width;
      this.height = height;
      this.palette = palette;
      let bits = 2;
      while ((1 << bits) < palette.length) bits++;
      this.bits = bits;
      this._header = this.makeHeader();
      this.parts = [this._header];
    }

    makeHeader() {
      const pal = this.palette;
      const bits = this.bits;
      const size = 1 << bits;

      const buf = [];
      const str = s => { for (let i = 0; i < s.length; i++) buf.push(s.charCodeAt(i)); };

      str('GIF89a');
      buf.push(this.width & 0xff, (this.width >> 8) & 0xff);
      buf.push(this.height & 0xff, (this.height >> 8) & 0xff);
      buf.push(0x80 | 0x70 | (bits - 1)); // 全局色表 + 8bit 色深
      buf.push(0, 0);

      for (let i = 0; i < size; i++) {
        const c = pal[i] || [0, 0, 0];
        buf.push(c[0], c[1], c[2]);
      }

      // 无限循环
      buf.push(0x21, 0xff, 0x0b);
      str('NETSCAPE2.0');
      buf.push(0x03, 0x01, 0x00, 0x00, 0x00);

      return new Uint8Array(buf);
    }

    addFrame(indices, delayCs) {
      const bits = this.bits;
      const data = lzwEncode(indices, bits);
      const blocks = Math.ceil(data.length / 255);
      // 8 字节图形控制扩展 + 11 字节图像描述符/minCodeSize + 数据子块 + 结束 0
      const out = new Uint8Array(19 + data.length + blocks + 1);
      let o = 0;

      // 图形控制扩展：disposal=1，无透明
      out[o++] = 0x21; out[o++] = 0xf9; out[o++] = 0x04; out[o++] = 0x04;
      out[o++] = delayCs & 0xff; out[o++] = (delayCs >> 8) & 0xff;
      out[o++] = 0x00; out[o++] = 0x00;

      // 图像描述符
      out[o++] = 0x2c;
      out[o++] = 0; out[o++] = 0; out[o++] = 0; out[o++] = 0;
      out[o++] = this.width & 0xff; out[o++] = (this.width >> 8) & 0xff;
      out[o++] = this.height & 0xff; out[o++] = (this.height >> 8) & 0xff;
      out[o++] = 0x00;
      out[o++] = bits;

      for (let i = 0; i < data.length; i += 255) {
        const n = Math.min(255, data.length - i);
        out[o++] = n;
        out.set(data.subarray(i, i + n), o);
        o += n;
      }
      out[o++] = 0;

      this.parts.push(out);
    }

    finish() {
      this.parts.push(new Uint8Array([0x3b]));
      let total = 0;
      for (const p of this.parts) total += p.length;
      const out = new Uint8Array(total);
      let off = 0;
      for (const p of this.parts) { out.set(p, off); off += p.length; }
      return out;
    }
  }

  /* ==================== 网络请求 / 预取缓存 ==================== */

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  function gmRequest(opts) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        timeout: 180000,
        ...opts,
        onload: resolve,
        onerror: () => reject(new Error('网络请求失败')),
        ontimeout: () => reject(new Error('请求超时')),
      });
    });
  }

  // 2026-12-19 起 tweet-result 要求由推文 ID 派生的签名参数 + Origin: https://platform.twitter.com
  // 移植自 vercel/react-tweet PR #229 的 getSignature，保证与 X embed 发出的参数一致
  function getSignature(id) {
    let seed = 9;
    for (const c of id) seed = Math.imul(seed ^ c.charCodeAt(0), 9 ** 9);
    seed ^= seed >>> 9;
    const rand = () => {
      let h = (seed += 0x6d2b79f5);
      h = Math.imul(h ^ (h >>> 15), h | 1);
      h ^= h + Math.imul(h ^ (h >>> 7), h | 61);
      return ((h ^ (h >>> 14)) >>> 0) / 2 ** 32;
    };
    const byte = () => Math.floor(rand() * 256);
    const range = (lo, hi) =>
      Number(((byte() * (hi - lo)) / 255 + lo).toFixed(2));
    const params = {};
    for (let i = 0; i < range(4, 10); i++) {
      const name = rand().toString(36).slice(2, 8);
      const digits =
        String(Number(id) * byte())
          .slice(-range(7, 15))
          .split('e')[0] || '-1';
      const reversed = [...digits].reverse().join('').replace(/0/g, '');
      params[name] = (Number(reversed) * Math.PI).toString(36).replace('.', '8');
    }
    return params;
  }

  function resolutionFromVariant(v) {
    let width = Number(v && v.width) || 0;
    let height = Number(v && v.height) || 0;
    if (!width || !height) {
      const m = String((v && v.url) || '').match(/\/(\d{2,5})x(\d{2,5})(?:[/?#]|$)/);
      if (m) { width = Number(m[1]) || 0; height = Number(m[2]) || 0; }
    }
    return { width, height };
  }

  function qualityLabelForVariant(v) {
    const { width, height } = resolutionFromVariant(v);
    if (width && height) return Math.min(width, height) + 'p';
    const bitrate = Number(v && v.bitrate) || 0;
    return bitrate > 0 ? Math.round(bitrate / 1000) + ' kbps' : '视频';
  }

  function estimateVariantSize(v, durationMs) {
    const bitrate = Number(v && v.bitrate) || 0;
    if (!(bitrate > 0) || !(durationMs > 0)) return 0;
    return bitrate * durationMs / 8000;
  }

  function formatEstimatedSize(bytes) {
    if (!(bytes > 0)) return '';
    if (bytes >= 1024 * 1024) {
      const mb = bytes / (1024 * 1024);
      return (mb >= 100 ? mb.toFixed(0) : mb.toFixed(1)) + ' MB';
    }
    return Math.max(1, Math.round(bytes / 1024)) + ' KB';
  }

  function getVideoQualityPref() {
    return videoQualityPref;
  }

  function setVideoQualityPref(pref) {
    const key = String(pref);
    videoQualityPref = Object.prototype.hasOwnProperty.call(VIDEO_QUALITY_MODES, key) ? key : 'ask';
    GM_setValue('twgif.videoQuality', videoQualityPref);
    return videoQualityPref;
  }

  // 按默认档位选变体：details 已按码率从高到低排序；分辨率档选不大于上限的最高码率变体
  function pickVariantByPreference(details, pref) {
    if (!Array.isArray(details) || !details.length) return null;
    if (pref === 'best') return details[0];
    if (pref === 'lowest') return details[details.length - 1];
    const cap = Number(pref);
    if (cap > 0) {
      const fits = details.find(v => {
        let side = (v.width && v.height) ? Math.min(v.width, v.height) : 0;
        if (!side && v.quality) {
          const m = String(v.quality).match(/^(\d+)p$/i);
          if (m) side = Number(m[1]) || 0;
        }
        return side > 0 && side <= cap;
      });
      return fits || details[details.length - 1];
    }
    return details[0];
  }

  // 返回按码率从高到低排序的全部 mp4 变体；解析失败不缓存，点击时会重新尝试
  async function resolveMediaInfo(id) {
    const token = ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
    const api = new URL('https://cdn.syndication.twimg.com/tweet-result');
    api.searchParams.set('id', id);
    api.searchParams.set('token', token);
    api.searchParams.set('lang', 'zh-cn');
    for (const [name, value] of Object.entries(getSignature(id))) {
      api.searchParams.set(name, value);
    }

    const res = await gmRequest({
      method: 'GET',
      url: api.toString(),
      responseType: 'json',
      headers: { Origin: 'https://platform.twitter.com', Accept: 'application/json' },
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error('推文接口返回 ' + res.status);
    }

    const data = res.response || {};
    const details = [];
    const seen = new Set();
    const addVideoInfo = info => {
      const durationMs = Number(info && info.duration_millis) || 0;
      for (const v of (info && info.variants) || []) {
        if (!v || v.content_type !== 'video/mp4' || !v.url || seen.has(v.url)) continue;
        seen.add(v.url);
        const { width, height } = resolutionFromVariant(v);
        details.push({
          url: v.url,
          bitrate: Number(v.bitrate) || 0,
          width,
          height,
          durationMs,
          quality: '',
          sizeBytes: estimateVariantSize(v, durationMs),
        });
      }
    };
    for (const m of data.mediaDetails || []) addVideoInfo(m && m.video_info);

    // 带外链卡片的视频推文（unified_card / video_website）不在 mediaDetails，
    // 视频变体嵌在 card.binding_values.unified_card.string_value 的 JSON 字符串里
    const bindings = data.card && data.card.binding_values;
    const unifiedRaw = bindings && bindings.unified_card && bindings.unified_card.string_value;
    if (typeof unifiedRaw === 'string' && unifiedRaw) {
      try {
        const unified = JSON.parse(unifiedRaw);
        const entities = (unified && unified.media_entities) || {};
        for (const entity of Object.values(entities)) {
          if (entity && entity.video_info) addVideoInfo(entity.video_info);
        }
      } catch (e) { /* 卡片 JSON 异常时忽略，保留 mediaDetails 结果 */ }
    }
    if (!details.length) throw new Error('这条推文没有视频/GIF');

    details.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
    for (const d of details) d.quality = qualityLabelForVariant(d);
    return {
      url: details[0].url,
      variants: details.map(d => d.url),
      variantDetails: details,
    };
  }

  async function resolveMediaURL(id) {
    return (await resolveMediaInfo(id)).url;
  }

  const RESOLVE_CACHE_TTL = 5 * 60 * 1000;
  const RESOLVE_CACHE_MAX = 20;
  const resolveCache = new Map(); // id -> { promise, info, done, ts }

  function pruneResolveCache() {
    const now = Date.now();
    for (const [k, rec] of Array.from(resolveCache)) {
      if (rec.done && now - rec.ts > RESOLVE_CACHE_TTL) resolveCache.delete(k);
    }
    while (resolveCache.size > RESOLVE_CACHE_MAX) {
      let victim = null;
      for (const [k, rec] of resolveCache) {
        if (rec.done) { victim = k; break; }
      }
      if (victim === null) victim = resolveCache.keys().next().value;
      if (victim === undefined) break;
      resolveCache.delete(victim);
    }
  }

  function storeResolvePromise(key, p) {
    const rec = { promise: p, info: null, done: false, ts: Date.now() };
    resolveCache.set(key, rec);
    p.then(info => {
      rec.info = info;
      rec.done = true;
      rec.ts = Date.now();
      rec.promise = null;
      pruneResolveCache();
    }, () => {
      if (resolveCache.get(key) === rec) resolveCache.delete(key);
    });
    p.catch(() => {});
    pruneResolveCache();
    return p;
  }

  // 解析缓存：同一推文只请求一次 tweet-result；失败不缓存，下一次右键/点击会重试
  function resolveMediaCached(id) {
    const key = String(id);
    const hit = resolveCache.get(key);
    if (hit) {
      if (!hit.done) return hit.promise;
      if (Date.now() - hit.ts <= RESOLVE_CACHE_TTL) return Promise.resolve(hit.info);
      resolveCache.delete(key);
    }
    return storeResolvePromise(key, resolveMediaInfo(key));
  }

  // 强制重新解析（URL 过期或变体全部 403 时）
  function resolveMediaFresh(id) {
    const key = String(id);
    return storeResolvePromise(key, resolveMediaInfo(key));
  }

  // 优先用页面 <video> 上的直链：X 的动画 GIF 元素 src 就是 video.twimg.com/tweet_video/*.mp4，
  // 可以跳过 tweet-result 接口请求；若播放器把 src 换成 blob:，还能从封面图推导同名 mp4。
  function directVideoURL(video) {
    try {
      const isMp4 = u => typeof u === 'string' && /^https?:\/\//i.test(u) && /\.mp4(?:[?#]|$)/i.test(u);
      if (isMp4(video.currentSrc)) return video.currentSrc;
      if (isMp4(video.src)) return video.src;

      const source = video.querySelector && video.querySelector('source[src]');
      if (source && isMp4(source.src)) return source.src;

      const poster = video.poster || '';
      const m = poster.match(/\/tweet_video_thumb\/([A-Za-z0-9_-]+)/);
      if (m) return 'https://video.twimg.com/tweet_video/' + m[1] + '.mp4';
    } catch (e) { /* ignore */ }
    return null;
  }

  /* ==================== 推文图片识别与处理 ==================== */

  // 只识别 X 推文媒体图（pbs.twimg.com/media/*），避免把头像/emoji/站点图标当推文图片
  function rawTweetImageURL(img) {
    try {
      if (!img || img.tagName !== 'IMG') return null;
      for (const u of [img.currentSrc, img.src]) {
        if (typeof u === 'string' && /^https?:\/\/pbs\.twimg\.com\/media\//i.test(u)) return u;
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  function isTweetImage(img) {
    return !!rawTweetImageURL(img);
  }

  // 默认取原图：把 URL 里的 name=small/large/medium 改为 name=orig，保留 format
  function directImageURL(img) {
    const raw = rawTweetImageURL(img);
    if (!raw) return null;
    try {
      const u = new URL(raw, location.href);
      if (/(^|\.)pbs\.twimg\.com$/i.test(u.hostname) && /^\/media\//i.test(u.pathname)) {
        u.searchParams.set('name', 'orig');
      }
      return u.href;
    } catch (e) {
      return raw;
    }
  }

  function mimeFromImageURL(url) {
    try {
      const u = new URL(url, location.href);
      const fmt = String(u.searchParams.get('format') || '').toLowerCase();
      if (fmt === 'jpg' || fmt === 'jpeg') return 'image/jpeg';
      if (fmt === 'png') return 'image/png';
      if (fmt === 'webp') return 'image/webp';
      if (fmt === 'gif') return 'image/gif';
      const m = u.pathname.match(/\.(jpe?g|png|webp|gif)$/i);
      if (m) return m[1].toLowerCase() === 'jpg' ? 'image/jpeg' : 'image/' + m[1].toLowerCase();
    } catch (e) { /* ignore */ }
    return 'image/jpeg';
  }

  function normalizeImageMime(contentType, url) {
    const clean = String(contentType || '').split(';')[0].trim().toLowerCase();
    if (clean === 'image/jpg') return 'image/jpeg';
    if (/^image\/(png|jpeg|webp|gif)$/.test(clean)) return clean;
    return mimeFromImageURL(url);
  }

  function extensionForImageMime(mime) {
    if (mime === 'image/png') return 'png';
    if (mime === 'image/webp') return 'webp';
    if (mime === 'image/gif') return 'gif';
    return 'jpg';
  }

  /* ==================== 视频下载预取与缓存 ==================== */

  const DOWNLOAD_CACHE_TTL = 60 * 1000;
  const DOWNLOAD_CACHE_MAX_ENTRIES = 3;
  const DOWNLOAD_CACHE_MAX_BYTES = 32 * 1024 * 1024;
  const HOVER_PREFETCH_CANCEL_MS = 15000;
  const DOWNLOAD_RETRY_DELAY_MS = 350;
  const downloadEntries = new Map(); // url -> entry（进行中或已完成缓存）

  function sizeLimitError() {
    return new Error('视频超过 ' + cfg.maxMB + 'MB 限制');
  }

  function makeVideoDownloadError(status) {
    const err = new Error('视频下载失败 ' + status);
    err.status = status;
    return err;
  }

  function isRetryableDownloadError(err) {
    const st = (err && err.status) || 0;
    return st === 403 || st === 429 || st >= 500;
  }

  function isSizeLimitError(err) {
    return !!(err && /^视频超过 /.test(String(err.message || '')));
  }

  function exceedsSizeLimit(loaded, total) {
    const maxBytes = cfg.maxMB * 1024 * 1024;
    return (total > 0 && total > maxBytes) || (loaded > maxBytes);
  }

  // 底层 GM 请求：保留 abort 句柄，并保证 abort 后迟到的回调不会重复 settle
  function rawGmRequest(opts) {
    let handle = null;
    let settled = false;
    let rejectFn = null;
    let abortReason = null;
    const promise = new Promise((resolve, reject) => {
      rejectFn = reject;
      const finishResolve = res => { if (settled) return; settled = true; resolve(res); };
      const finishReject = err => { if (settled) return; settled = true; reject(err); };
      try {
        const reqOpts = {
          timeout: 180000,
          ...opts,
          onload: res => finishResolve(res),
          onerror: () => finishReject(new Error('网络请求失败')),
          ontimeout: () => finishReject(new Error('请求超时')),
          onabort: () => finishReject(abortReason || new Error('已取消')),
        };
        if (opts.onprogress) {
          const userProgress = opts.onprogress;
          reqOpts.onprogress = e => { if (!settled) userProgress(e); };
        }
        handle = GM_xmlhttpRequest(reqOpts);
      } catch (err) {
        finishReject(err);
      }
    });
    return {
      promise,
      abort(reason) {
        abortReason = reason || new Error('已取消');
        if (settled) return;
        try {
          if (handle && typeof handle.abort === 'function') handle.abort();
        } catch (e) { /* ignore */ }
        if (!settled) {
          settled = true;
          rejectFn(abortReason);
        }
      },
    };
  }

  function gmDownloadAttempt(url, headers, onProgress, setAbort, entry) {
    let req = null;
    const opts = {
      method: 'GET',
      url,
      responseType: 'arraybuffer',
      onprogress: e => {
        if (!e || (entry && entry.aborted)) return;
        const loaded = Number(e.loaded) || 0;
        const total = Number(e.total) || 0;
        if (exceedsSizeLimit(loaded, total)) {
          if (req) req.abort(sizeLimitError());
          return;
        }
        onProgress(loaded, total);
      },
    };
    if (headers) opts.headers = headers;
    req = rawGmRequest(opts);
    setAbort(reason => req.abort(reason));
    return req.promise.then(res => {
      if (!res || res.status < 200 || res.status >= 300) {
        throw makeVideoDownloadError(res ? res.status : 0);
      }
      const buf = res.response;
      if (!buf) throw new Error('视频响应为空');
      const byteLength = buf.byteLength || 0;
      if (byteLength > cfg.maxMB * 1024 * 1024) throw sizeLimitError();
      return buf;
    });
  }

  function canUsePageFetch() {
    try {
      if (window.__twgifDisablePageFetch) return false;
      if (typeof window.__twgifPageFetch === 'function') return true;
      if (typeof location === 'undefined') return false;
      return /(^|\.)(x|twitter)\.com$/i.test(location.hostname || '');
    } catch (e) {
      return false;
    }
  }

  // 403 回退：在页面上下文 fetch（自带 Referer/Origin，可能命中浏览器缓存）；
  // 只在 x.com/twitter.com 或测试显式提供 __twgifPageFetch 时启用。
  async function pageFetchAttempt(url, onProgress, setAbort) {
    const fetchFn = typeof window.__twgifPageFetch === 'function'
      ? window.__twgifPageFetch
      : (typeof unsafeWindow !== 'undefined' && unsafeWindow.fetch
          ? unsafeWindow.fetch.bind(unsafeWindow)
          : window.fetch.bind(window));
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    setAbort(() => { try { if (controller) controller.abort(); } catch (e) { /* ignore */ } });

    let res;
    try {
      res = await fetchFn(url, {
        credentials: 'omit',
        signal: controller ? controller.signal : undefined,
      });
    } catch (err) {
      throw new Error('页面下载失败');
    }
    if (!res || !res.ok) throw makeVideoDownloadError(res ? res.status : 0);

    const lenHeader = res.headers && res.headers.get ? res.headers.get('content-length') : null;
    const total = lenHeader ? Number(lenHeader) : 0;
    if (exceedsSizeLimit(0, total)) throw sizeLimitError();

    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const chunks = [];
      let loaded = 0;
      for (;;) {
        let part;
        try {
          part = await reader.read();
        } catch (err) {
          throw new Error('页面下载失败');
        }
        if (part.done) break;
        const value = part.value;
        if (!value) continue;
        loaded += value.byteLength;
        if (exceedsSizeLimit(loaded, total)) {
          try { await reader.cancel(); } catch (e) { /* ignore */ }
          throw sizeLimitError();
        }
        chunks.push(value);
        onProgress(loaded, total);
      }
      const out = new Uint8Array(loaded);
      let off = 0;
      for (const c of chunks) {
        out.set(c, off);
        off += c.byteLength;
      }
      if (loaded > cfg.maxMB * 1024 * 1024) throw sizeLimitError();
      return out.buffer;
    }

    let buf;
    try {
      buf = await res.arrayBuffer();
    } catch (err) {
      throw new Error('页面下载失败');
    }
    if (buf.byteLength > cfg.maxMB * 1024 * 1024) throw sizeLimitError();
    onProgress(buf.byteLength, buf.byteLength);
    return buf;
  }

  /* ==================== 图片下载 ==================== */

  function responseHeaderValue(res, name) {
    const raw = res && (res.responseHeaders || res.headers);
    if (typeof raw !== 'string') return '';
    const lower = name.toLowerCase();
    for (const line of raw.split(/\r?\n/)) {
      const idx = line.indexOf(':');
      if (idx < 0) continue;
      if (line.slice(0, idx).trim().toLowerCase() === lower) return line.slice(idx + 1).trim();
    }
    return '';
  }

  async function pageFetchImage(url, onProgress) {
    const fetchFn = typeof window.__twgifPageFetch === 'function'
      ? window.__twgifPageFetch
      : (typeof unsafeWindow !== 'undefined' && unsafeWindow.fetch
          ? unsafeWindow.fetch.bind(unsafeWindow)
          : window.fetch.bind(window));
    let res;
    try {
      res = await fetchFn(url, { credentials: 'omit' });
    } catch (err) {
      throw new Error('页面图片下载失败');
    }
    if (!res || !res.ok) {
      const err = new Error('图片下载失败 ' + (res ? res.status : 0));
      err.status = res ? res.status : 0;
      throw err;
    }
    const mime = normalizeImageMime(res.headers && res.headers.get ? res.headers.get('content-type') : '', url);
    const lenHeader = res.headers && res.headers.get ? res.headers.get('content-length') : null;
    const total = lenHeader ? Number(lenHeader) || 0 : 0;
    let buffer;
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const chunks = [];
      let loaded = 0;
      for (;;) {
        let part;
        try {
          part = await reader.read();
        } catch (err) {
          throw new Error('页面图片下载失败');
        }
        if (part.done) break;
        if (!part.value) continue;
        chunks.push(part.value);
        loaded += part.value.byteLength;
        onProgress(loaded, total);
      }
      const out = new Uint8Array(loaded);
      let off = 0;
      for (const c of chunks) {
        out.set(c, off);
        off += c.byteLength;
      }
      buffer = out.buffer;
    } else {
      try {
        buffer = await res.arrayBuffer();
      } catch (err) {
        throw new Error('页面图片下载失败');
      }
      onProgress(buffer.byteLength, buffer.byteLength);
    }
    return { buffer, mime };
  }

  async function gmFetchImage(url, onProgress) {
    const req = rawGmRequest({
      method: 'GET',
      url,
      responseType: 'arraybuffer',
      headers: { Referer: 'https://x.com/' },
      onprogress: e => {
        if (!e) return;
        onProgress(Number(e.loaded) || 0, Number(e.total) || 0);
      },
    });
    const res = await req.promise;
    if (!res || res.status < 200 || res.status >= 300) {
      const err = new Error('图片下载失败 ' + (res ? res.status : 0));
      err.status = res ? res.status : 0;
      throw err;
    }
    const buffer = res.response;
    if (!buffer) throw new Error('图片响应为空');
    const mime = normalizeImageMime(responseHeaderValue(res, 'content-type'), url);
    onProgress(buffer.byteLength || 0, buffer.byteLength || 0);
    return { buffer, mime };
  }

  // 优先用页面上下文 fetch（可能命中页面已加载的原图缓存），失败回退 GM_xmlhttpRequest
  async function downloadImage(url, onProgress) {
    if (canUsePageFetch() && /^https?:\/\/pbs\.twimg\.com\//i.test(url)) {
      try {
        return await pageFetchImage(url, onProgress);
      } catch (err) { /* 页面 fetch 失败/CORS 时回退 GM */ }
    }
    return gmFetchImage(url, onProgress);
  }

  function evictDownloadEntry(entry) {
    if (!entry) return;
    if (entry.status === 'running') return;
    if (downloadEntries.get(entry.url) === entry) downloadEntries.delete(entry.url);
    if (entry.cleanupTimer) { clearTimeout(entry.cleanupTimer); entry.cleanupTimer = null; }
    entry.bytes = null;
    entry.listeners.clear();
  }

  function pruneDownloadCache(keepUrl) {
    const now = Date.now();
    for (const e of Array.from(downloadEntries.values())) {
      if (e.status === 'done' && now - e.ts > DOWNLOAD_CACHE_TTL) evictDownloadEntry(e);
    }
    const evictable = Array.from(downloadEntries.values())
      .filter(e => e.status === 'done' && e.url !== keepUrl)
      .sort((a, b) => a.ts - b.ts);
    let totalBytes = 0;
    for (const e of downloadEntries.values()) {
      if (e.status === 'done') totalBytes += (e.bytes ? e.bytes.byteLength : 0);
    }
    while (evictable.length &&
           (downloadEntries.size > DOWNLOAD_CACHE_MAX_ENTRIES || totalBytes > DOWNLOAD_CACHE_MAX_BYTES)) {
      const e = evictable.shift();
      totalBytes -= e.bytes ? e.bytes.byteLength : 0;
      evictDownloadEntry(e);
    }
  }

  function abortDownloadEntry(entry, reason) {
    if (!entry || entry.status !== 'running' || entry.aborted) return;
    entry.aborted = true;
    if (downloadEntries.get(entry.url) === entry) downloadEntries.delete(entry.url);
    try {
      if (entry.abortCurrent) entry.abortCurrent(reason || new Error('已取消'));
    } catch (e) { /* ignore */ }
  }

  function runDownloadEntry(entry) {
    const notify = () => {
      const total = entry.total || 0;
      for (const fn of Array.from(entry.listeners)) {
        try { fn(entry.loaded, total); } catch (e) { /* ignore */ }
      }
    };
    const onProgress = (loaded, total) => {
      if (entry.status !== 'running' || entry.aborted) return;
      entry.loaded = loaded || 0;
      entry.total = total || 0;
      notify();
    };
    const setAbort = fn => { entry.abortCurrent = fn; };

    (async () => {
      try {
        let buf = null;
        let firstErr = null;
        let pageErr = null;
        // 优先走页面上下文流式 fetch：走浏览器网络栈/连接复用，可能命中页面已播放视频的浏览器缓存
        const pageFetchable = canUsePageFetch() &&
          /^https:\/\/video(?:-s)?\.twimg\.com\//i.test(entry.url || '');
        if (pageFetchable) {
          try {
            buf = await pageFetchAttempt(entry.url, onProgress, setAbort);
          } catch (err) {
            if (entry.aborted) throw new Error('已取消');
            if (isSizeLimitError(err)) throw err;
            pageErr = err;
          }
        }
        if (!buf) {
          try {
            buf = await gmDownloadAttempt(entry.url, null, onProgress, setAbort, entry);
          } catch (err) {
            if (entry.aborted) throw new Error('已取消');
            if (isSizeLimitError(err)) throw err;
            if (!isRetryableDownloadError(err)) throw err;
            firstErr = err;
          }
        }
        if (!buf && firstErr) {
          await sleep(DOWNLOAD_RETRY_DELAY_MS);
          if (entry.aborted) throw new Error('已取消');
          try {
            buf = await gmDownloadAttempt(entry.url, { Referer: 'https://x.com/' }, onProgress, setAbort, entry);
          } catch (err) {
            if (entry.aborted) throw new Error('已取消');
            if (isSizeLimitError(err)) throw err;
            // 明确的非可重试 HTTP 状态（如 404）：直接失败，交给上层回退 API
            if (err && err.status && !isRetryableDownloadError(err)) throw err;
            // 页面 fetch 已作为首选尝试过；这里不再重复尝试，直接抛出可重试状态
            throw (err && err.status) ? err : firstErr;
          }
        }
        if (!buf) throw firstErr || pageErr || new Error('视频响应为空');
        if (entry.aborted) throw new Error('已取消');
        const size = buf.byteLength || 0;
        if (size > cfg.maxMB * 1024 * 1024) throw sizeLimitError();

        entry.status = 'done';
        entry.bytes = buf;
        entry.loaded = size;
        entry.total = size;
        entry.ts = Date.now();
        entry.abortCurrent = null;
        notify();
        entry.cleanupTimer = setTimeout(() => evictDownloadEntry(entry), DOWNLOAD_CACHE_TTL);
        pruneDownloadCache(entry.url);
        entry._resolve(buf);
      } catch (err) {
        entry.status = 'failed';
        entry.error = err;
        entry.ts = Date.now();
        entry.abortCurrent = null;
        if (downloadEntries.get(entry.url) === entry) downloadEntries.delete(entry.url);
        entry._reject(err);
      }
    })();
  }

  // 同一 URL 的并发任务 / GIF 与视频切换 / 重复右键共用一次下载
  function startDownloadEntry(url, opts) {
    pruneDownloadCache();
    const existing = downloadEntries.get(url);
    if (existing && (existing.status === 'running' || existing.status === 'done')) {
      return existing;
    }
    if (existing) evictDownloadEntry(existing);
    const entry = {
      url,
      status: 'running',
      loaded: 0,
      total: 0,
      bytes: null,
      listeners: new Set(),
      pinned: !!(opts && opts.pinned),
      abortCurrent: null,
      aborted: false,
      error: null,
      ts: Date.now(),
      cleanupTimer: null,
    };
    entry.promise = new Promise((resolve, reject) => {
      entry._resolve = resolve;
      entry._reject = reject;
    });
    entry.promise.catch(() => {});
    downloadEntries.set(url, entry);
    runDownloadEntry(entry);
    return entry;
  }

  function subscribeDownload(entry, fn) {
    entry.listeners.add(fn);
    if (entry.loaded > 0 || entry.total > 0) {
      try { fn(entry.loaded, entry.total || 0); } catch (e) { /* ignore */ }
    }
    return () => entry.listeners.delete(fn);
  }

  /* ---------- 右键解析 + 悬停预下载 ---------- */

  const ctxPrefetch = new WeakMap();
  const hoverPrefetchSessions = new Set();

  function ctxLiveVideoURL(ctx) {
    if (!ctx) return null;
    return (ctx.video && ctx.video.isConnected && directVideoURL(ctx.video)) || ctx.videoURL || null;
  }

  function ctxLiveImageURL(ctx) {
    if (!ctx) return null;
    return (ctx.image && ctx.image.isConnected && directImageURL(ctx.image)) || ctx.imageURL || null;
  }

  function cleanupHoverSession(session) {
    if (!session) return;
    hoverPrefetchSessions.delete(session);
    if (session.timer) { clearTimeout(session.timer); session.timer = null; }
  }

  function trackHoverSession(session, entry) {
    if (!session || session.pinned || session.aborted) return;
    hoverPrefetchSessions.add(session);
    if (!session.timer) {
      session.timer = setTimeout(() => {
        session.timer = null;
        if (session.pinned) return;
        session.aborted = true;
        cleanupHoverSession(session);
        if (session.entry && session.entry.status === 'running') abortDownloadEntry(session.entry);
      }, HOVER_PREFETCH_CANCEL_MS);
    }
    entry.promise.then(() => cleanupHoverSession(session), () => cleanupHoverSession(session));
  }

  // 右键即预解析：无 DOM 直链（普通视频 blob:）时提前请求 tweet-result
  function prefetchResolveForCtx(ctx) {
    if (!ctx || !ctx.id || ctx.kind === 'image') return;
    if (ctxLiveVideoURL(ctx)) return;
    const cand = (Array.isArray(ctx.candidates) && ctx.candidates[0]) || { id: ctx.id, author: ctx.author };
    if (!cand || !cand.id) return;
    resolveMediaCached(cand.id).catch(() => {});
  }

  // 悬停保存菜单项时提前下载；点击时由 pinCtxPrefetch 接管，菜单关闭会取消未接管的预取
  function prefetchForCtx(ctx) {
    if (!ctx || !ctx.id || ctx.kind === 'image') return;
    let session = ctxPrefetch.get(ctx);
    if (!session) {
      session = { ctx, pinned: false, aborted: false, entry: null, timer: null };
      ctxPrefetch.set(ctx, session);
    }
    if (session.aborted) return;

    const direct = ctxLiveVideoURL(ctx);
    if (direct) {
      if (!session.entry) {
        session.entry = startDownloadEntry(direct, { pinned: session.pinned });
        if (!session.pinned && session.entry.status === 'running') trackHoverSession(session, session.entry);
      }
      return;
    }

    const cand = (Array.isArray(ctx.candidates) && ctx.candidates[0]) || { id: ctx.id, author: ctx.author };
    if (!cand || !cand.id) return;
    resolveMediaCached(cand.id).then(info => {
      if (session.aborted || session.entry) return;
      session.entry = startDownloadEntry(info.url, { pinned: session.pinned });
      if (!session.pinned && session.entry.status === 'running') trackHoverSession(session, session.entry);
    }).catch(() => {});
  }

  function pinCtxPrefetch(ctx) {
    const session = ctx && ctxPrefetch.get(ctx);
    if (!session) return;
    session.pinned = true;
    cleanupHoverSession(session);
    if (session.entry) session.entry.pinned = true;
  }

  function cancelHoverPrefetches() {
    for (const session of Array.from(hoverPrefetchSessions)) {
      if (session.pinned) { cleanupHoverSession(session); continue; }
      session.aborted = true;
      cleanupHoverSession(session);
      if (session.entry && session.entry.status === 'running') abortDownloadEntry(session.entry);
    }
  }

  /* ==================== 视频逐帧取样 ==================== */

  function waitEvent(el, name, timeout, errName) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { cleanup(); reject(new Error(name + ' 超时')); }, timeout || 15000);
      function on() { cleanup(); resolve(); }
      function onErr() { cleanup(); reject(new Error(errName || '媒体元素报错')); }
      function cleanup() {
        el.removeEventListener(name, on);
        if (errName) el.removeEventListener('error', onErr);
        clearTimeout(timer);
      }
      el.addEventListener(name, on);
      if (errName) el.addEventListener('error', onErr);
    });
  }

  function seekTo(video, t) {
    const target = Math.max(0, Math.min(t, video.duration - 0.001));
    if (Math.abs(video.currentTime - target) < 0.0005) return Promise.resolve();

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { cleanup(); reject(new Error('跳帧超时')); }, 5000);
      function on() { cleanup(); resolve(); }
      function cleanup() { video.removeEventListener('seeked', on); clearTimeout(timer); }
      video.addEventListener('seeked', on);
      try { video.currentTime = target; } catch (e) { cleanup(); reject(e); }
    });
  }

  // 多任务同时编码时让出事件循环，让另一个任务的 seeked 事件能派发；
  // 单任务不 yield，保持基准耗时与输出不变。
  function yieldToUI() {
    if (typeof scheduler !== 'undefined' && scheduler && typeof scheduler.yield === 'function') {
      return scheduler.yield();
    }
    return new Promise(resolve => {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => { ch.port1.close(); resolve(); };
      ch.port2.postMessage(0);
    });
  }

  async function videoToGif(objectURL, onProgress, options) {
    const cooperative = !!(options && options.cooperative);
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;pointer-events:none;';
    video.src = objectURL;
    document.body.appendChild(video);

    try {
      await waitEvent(video, 'loadeddata', 20000, '视频解码失败');
      if (!isFinite(video.duration) || video.duration <= 0) throw new Error('读不到视频时长');

      const duration = Math.min(video.duration, cfg.maxSeconds);
      const fps = Math.max(2, Math.min(30, cfg.fps));
      const totalFrames = Math.max(1, Math.floor(duration * fps));

      let w = Math.max(80, Math.min(1080, cfg.width));
      w = Math.round(w / 2) * 2;
      const h = Math.max(2, Math.round(video.videoHeight * w / video.videoWidth));

      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });

      // 提前发起 seek，并挂空 catch：即使后续编码抛错也不会产生未处理的 rejection
      const startSeek = t => {
        const p = seekTo(video, t);
        p.catch(() => {});
        return p;
      };

      // 第一遍：抽样取色；每次取完像素就发起下一次 seek，与采样/回调/量化重叠
      let samples = [];
      const sampleCount = Math.min(totalFrames, 6);
      const sampleTime = i => (i + 0.5) * duration / sampleCount;
      let pendingSeek = startSeek(sampleTime(0));
      for (let i = 0; i < sampleCount; i++) {
        await pendingSeek;
        ctx.drawImage(video, 0, 0, w, h);
        const px = ctx.getImageData(0, 0, w, h).data;

        // 最后一次采样后直接预取编码首帧，让量化/建表耗时掩盖这次 seek
        pendingSeek = startSeek(i + 1 < sampleCount ? sampleTime(i + 1) : 0);

        for (let p = 0; p < px.length; p += 128) {
          samples.push([px[p], px[p + 1], px[p + 2]]);
        }
        onProgress('palette', i + 1, sampleCount);
      }

      if (samples.length > 15000) {
        const step = samples.length / 15000;
        const out = [];
        for (let i = 0; i < 15000; i++) out.push(samples[Math.floor(i * step)]);
        samples = out;
      }

      const palette = quantize(samples, 256);
      if (cooperative) await yieldToUI();
      const map = makeMapper(palette);
      const mapCache = map.cache;
      const mapRemap = map.remap;
      const writer = new GifWriter(w, h, palette);
      const delay = Math.max(2, Math.round(100 / fps));

      // 第二遍：逐帧编码；画完当前帧就 seek 下一帧，把 seek 延迟藏在映射/LZW 编码期间
      const frameSize = w * h;
      for (let i = 0; i < totalFrames; i++) {
        await pendingSeek;
        ctx.drawImage(video, 0, 0, w, h);
        const px = ctx.getImageData(0, 0, w, h).data;

        pendingSeek = i + 1 < totalFrames ? startSeek((i + 1) / fps) : null;

        // 内联最近色缓存查表，避免 600 万次函数调用
        const indices = new Uint8Array(frameSize);
        for (let p = 0, q = 0; q < frameSize; p += 4, q++) {
          const r = px[p], g = px[p + 1], b = px[p + 2];
          const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
          let idx = mapCache[key];
          if (idx < 0) {
            idx = mapRemap(r, g, b);
            mapCache[key] = idx;
          }
          indices[q] = idx;
        }
        writer.addFrame(indices, delay);
        onProgress('encode', i + 1, totalFrames);
        if (cooperative) await yieldToUI();
      }

      return writer.finish();
    } finally {
      video.removeAttribute('src');
      video.load();
      video.remove();
    }
  }

  /* ==================== 下载 ==================== */

  // 同一页面连续触发自动下载会被 Chrome 拦截/弹权限提示，串行并拉开间隔
  let downloadChain = Promise.resolve();

  function saveBlob(blob, filename) {
    const run = downloadChain.then(async () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        URL.revokeObjectURL(a.href);
        a.remove();
      }, 15000);
      await sleep(400);
    });
    downloadChain = run.catch(() => {});
    return run;
  }

  /* ==================== 剪贴板（路线0：HTML data URL） ==================== */

  function bytesToBase64(bytes) {
    const CHUNK = 0x8000;
    let binary = '';
    for (let i = 0; i < bytes.length; i += CHUNK) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
    }
    return btoa(binary);
  }

  // 把整个图片/GIF 以 data URL 嵌进 <img>，以 HTML 形式写剪贴板；能否保留动画取决于粘贴方是否解析 data URL
  function mediaClipboardHtml(bytes, mime, filename) {
    const alt = String(filename || 'twgif.gif').replace(/[&"<>]/g, '');
    return '<img src="data:' + (mime || 'image/gif') + ';base64,' + bytesToBase64(bytes) + '" alt="' + alt + '">';
  }

  function gifClipboardHtml(gif, filename) {
    return mediaClipboardHtml(gif, 'image/gif', filename || 'twgif.gif');
  }

  function canvasToPngBlob(canvas) {
    return new Promise((resolve, reject) => {
      try {
        canvas.toBlob(blob => {
          if (blob) resolve(blob);
          else reject(new Error('图片转码失败'));
        }, 'image/png');
      } catch (err) {
        reject(err);
      }
    });
  }

  function drawToPngBlob(source, width, height) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, width);
    canvas.height = Math.max(1, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) return Promise.reject(new Error('图片转码失败'));
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    return canvasToPngBlob(canvas);
  }

  // Chromium 的 ClipboardItem 只接受 image/png，这里把 jpg/webp 等先转成 PNG
  async function imageBufferToPngBlob(buffer, mime) {
    const srcBlob = new Blob([buffer], { type: mime || 'image/jpeg' });
    if (mime === 'image/png') return srcBlob;
    if (typeof createImageBitmap === 'function') {
      let bitmap = null;
      try {
        bitmap = await createImageBitmap(srcBlob);
        const blob = await drawToPngBlob(bitmap, bitmap.width, bitmap.height);
        if (blob) return blob;
      } catch (err) { /* 回退 <img> 解码 */ } finally {
        if (bitmap && typeof bitmap.close === 'function') bitmap.close();
      }
    }
    const url = URL.createObjectURL(srcBlob);
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('图片解码失败'));
        el.src = url;
      });
      return await drawToPngBlob(img, img.naturalWidth || img.width, img.naturalHeight || img.height);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  // 保存图片默认路线：写原生 image/png + text/plain 文件名；裁剪/不支持时回退 HTML data URL
  async function copyImageToClipboard(buffer, mime, filename) {
    const name = String(filename || 'twgif.png');
    const CI = typeof ClipboardItem !== 'undefined' ? ClipboardItem
      : (typeof window !== 'undefined' ? window.ClipboardItem : undefined);
    let pngBlob = null;
    try {
      pngBlob = await imageBufferToPngBlob(buffer, mime);
    } catch (err) {
      console.warn('[twgif] 图片转 PNG 失败，回退 HTML 剪贴板', err);
    }
    if (pngBlob && typeof navigator !== 'undefined' && navigator.clipboard &&
        typeof navigator.clipboard.write === 'function' && typeof CI === 'function') {
      try {
        await navigator.clipboard.write([new CI({
          'image/png': pngBlob,
          'text/plain': new Blob([name], { type: 'text/plain' }),
        })]);
        return { ok: true, formats: ['png', 'text'] };
      } catch (err) {
        console.warn('[twgif] image/png 剪贴板写入失败，回退 HTML data URL', err);
      }
    }
    const html = mediaClipboardHtml(new Uint8Array(buffer), mime || 'image/jpeg', name);
    if (typeof GM_setClipboard === 'function') {
      try {
        GM_setClipboard(html, 'html');
        return { ok: true, formats: ['html'] };
      } catch (err) {
        console.warn('[twgif] GM_setClipboard 写入失败', err);
      }
    } else {
      console.warn('[twgif] GM_setClipboard 不可用，跳过图片剪贴板复制');
    }
    return { ok: false, formats: [] };
  }

  // 一次写入两种剪贴板格式：
  //   text/html  → <img src="data:image/gif;base64,...">（微信等解析 HTML 的应用可粘贴动图）
  //   text/plain → 文件名（记事本 / 搜索框 / 代码编辑器等只读纯文本的应用可粘贴）
  // navigator.clipboard.write 被拒或不可用时回退到 GM_setClipboard(html)，保证微信路线不退化。
  async function copyGifToClipboard(gif, filename) {
    const name = String(filename || 'twgif.gif');
    const html = gifClipboardHtml(gif, name);
    const CI = typeof ClipboardItem !== 'undefined' ? ClipboardItem
      : (typeof window !== 'undefined' ? window.ClipboardItem : undefined);
    if (typeof navigator !== 'undefined' && navigator.clipboard &&
        typeof navigator.clipboard.write === 'function' && typeof CI === 'function') {
      try {
        await navigator.clipboard.write([new CI({
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob([name], { type: 'text/plain' }),
        })]);
        return { ok: true, formats: ['html', 'text'] };
      } catch (err) {
        console.warn('[twgif] 双格式剪贴板写入失败，回退 GM_setClipboard', err);
      }
    }
    if (typeof GM_setClipboard === 'function') {
      try {
        GM_setClipboard(html, 'html');
        return { ok: true, formats: ['html'] };
      } catch (err) {
        console.warn('[twgif] GM_setClipboard 写入失败', err);
      }
    } else {
      console.warn('[twgif] GM_setClipboard 不可用，跳过剪贴板复制');
    }
    return { ok: false, formats: [] };
  }

  /* ==================== 推文定位 ==================== */

  function cleanAuthor(name) {
    return String(name || '').replace(/[^\w]/g, '') || 'x';
  }

  // 解析 /<author>/status/<id>（兼容 /video/1、/photo/1、绝对地址与 query）
  function parseStatusLink(link) {
    const href = link && (link.getAttribute ? link.getAttribute('href') : link);
    const m = String(href || '').match(/\/([^/?#]+)\/status(?:es)?\/(\d+)(?:[/?#]|$)/);
    if (!m) return null;
    return { id: m[2], author: cleanAuthor(m[1]) };
  }

  function pageTweetTarget() {
    const pathname = (typeof location !== 'undefined' && location.pathname) || '';
    const m = pathname.match(/^\/([^/]+)\/status(?:es)?\/(\d+)/);
    if (m) return { id: m[2], author: cleanAuthor(m[1]) };
    const m2 = pathname.match(/\/status(?:es)?\/(\d+)/);
    return m2 ? { id: m2[1], author: 'x' } : null;
  }

  // 从 video 收集候选推文，按“离视频由近到远”排序：
  // 1) 包裹 video 的链接；2) 各层祖先里的 /status/ 链接（同一祖先内按 DOM 顺序）；
  // 3) 当前页面 URL。引用推文卡片通常没有自己的 [role="group"]，但其卡片内（或包裹视频的
  // <a>）有指向被引用推文的状态链接，因此第一个候选就是被引用推文，而不是外层回复。
  function collectTweetTargets(mediaEl) {
    const out = [];
    const seen = new Set();
    const add = t => {
      if (t && t.id && !seen.has(t.id)) {
        seen.add(t.id);
        out.push({ id: t.id, author: t.author || 'x' });
      }
    };

    try {
      if (mediaEl.closest) add(parseStatusLink(mediaEl.closest('a[href*="/status/"]')));
    } catch (e) { /* ignore */ }

    let el = mediaEl.parentElement;
    for (let depth = 0; el && el !== document.body && el !== document.documentElement && depth < 40; depth++, el = el.parentElement) {
      if (!el.querySelectorAll) continue;
      const links = el.querySelectorAll('a[href*="/status/"]');
      for (let i = 0; i < links.length; i++) add(parseStatusLink(links[i]));
    }

    add(pageTweetTarget());
    return out;
  }

  /* ==================== 右键菜单注入 ==================== */

  let lastCtx = null;      // { kind, id, author, candidates, videoURL, imageURL, video, image }
  let menuTheme = null;    // { bg, fg, border } 取自 X 菜单本身，toast 复用

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none';
  }

  // 右键落点常被媒体上层的按钮/遮罩挡住，所以用 elementsFromPoint 找光标下的 video 或推文图片
  function findMediaAtPoint(x, y, target) {
    if (typeof document.elementsFromPoint === 'function') {
      const els = document.elementsFromPoint(x, y);
      for (const el of els) {
        if (!el || el.nodeType !== 1) continue;
        if (el.tagName === 'VIDEO') return { kind: 'video', el };
        if (el.tagName === 'IMG' && isTweetImage(el)) return { kind: 'image', el };
        if (el.querySelectorAll) {
          const vids = el.querySelectorAll('video');
          if (vids.length === 1) {
            const r = vids[0].getBoundingClientRect();
            if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return { kind: 'video', el: vids[0] };
          }
          for (const img of el.querySelectorAll('img')) {
            if (!isTweetImage(img)) continue;
            const r = img.getBoundingClientRect();
            if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return { kind: 'image', el: img };
          }
        }
      }
    }
    if (target && target.closest) {
      const img = target.closest('img');
      if (img && isTweetImage(img)) return { kind: 'image', el: img };
      const art = target.closest('article');
      if (art) {
        const v = art.querySelector('video');
        if (v) return { kind: 'video', el: v };
        for (const im of art.querySelectorAll('img')) {
          if (isTweetImage(im)) return { kind: 'image', el: im };
        }
      }
    }
    return null;
  }

  function downloadIconSVG() {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('xmlns', NS);
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '1em');
    svg.setAttribute('height', '1em');
    svg.setAttribute('fill', 'currentColor');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('data-icon', 'icon-download');
    svg.setAttribute('display', 'flex');
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d',
      'M11 3a1 1 0 0 1 2 0v9.586l2.293-2.293a1 1 0 0 1 1.414 1.414l-4 4a1 1 0 0 1-1.414 0l-4-4a1 1 0 1 1 1.414-1.414L11 12.586V3Z' +
      'm-8 12a1 1 0 0 1 1 1v2h14v-2a1 1 0 1 1 2 0v3a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1Z');
    svg.appendChild(path);
    return svg;
  }

  const MENU_INJECT = {
    gif: { attr: '1', text: '保存 GIF 图片' },
    video: { attr: 'video', text: '保存视频' },
    image: { attr: 'image', text: '保存图片' },
  };

  // 每个菜单只探测一次原生 hover 背景：
  // 新版 X 的 hover 由 React 给原生项切换 class 加背景，克隆出来的项不在 React 树里，必须自己复现；
  // 旧版紧凑菜单依赖 data-highlighted CSS，合成 mouseover 不会改变背景，探测不到时走原逻辑。
  let menuHoverStates = new WeakMap();

  function hasPaint(bg) {
    if (!bg || bg === 'transparent') return false;
    const m = String(bg).match(/^rgba?\(([^)]+)\)$/i);
    if (!m) return true;
    const parts = m[1].split(/[,\s/]+/).filter(Boolean);
    return parts.length < 4 || parseFloat(parts[3]) > 0;
  }

  function getMenuHoverState(menu) {
    let state = menuHoverStates.get(menu);
    if (!state) {
      state = { bg: null, probed: false, watchers: [] };
      menuHoverStates.set(menu, state);
    }
    return state;
  }

  // 注意：必须在克隆完所有注入项之后再调用。探测期间原生项会短暂带上 hover class，
  // 若先探测再克隆，克隆节点会永久带着 hover class / 背景。
  function startMenuHoverProbe(styleAnchor, state) {
    if (!styleAnchor || state.probed) return;
    state.probed = true;
    try {
      const baseBg = getComputedStyle(styleAnchor).backgroundColor;
      styleAnchor.dispatchEvent(new MouseEvent('mouseover', {
        bubbles: true, cancelable: true, relatedTarget: document.body,
      }));
      const startedAt = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      let lastBg = null;
      let stable = 0;
      const finish = () => {
        try {
          styleAnchor.dispatchEvent(new MouseEvent('mouseout', {
            bubbles: true, cancelable: true, relatedTarget: document.body,
          }));
        } catch (e) { /* ignore */ }
      };
      const done = bg => {
        finish();
        if (hasPaint(bg) && bg !== baseBg) {
          state.bg = bg;
          for (const fn of state.watchers) { try { fn(); } catch (e) { /* ignore */ } }
        }
      };
      const tick = () => {
        if (!styleAnchor.isConnected) return;
        const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        const bg = getComputedStyle(styleAnchor).backgroundColor;
        // 真实 X 的 React hover 类可能异步挂上，且背景有约 300ms 过渡：
        // 必须等背景真正离开 baseBg 并连续 4 帧不变，才记为最终 hover 色
        if (hasPaint(bg) && bg !== baseBg) {
          if (bg === lastBg) stable++;
          else { stable = 0; lastBg = bg; }
          if (stable >= 4) { done(bg); return; }
        }
        if (now - startedAt > 1200) {
          done(hasPaint(bg) && bg !== baseBg ? bg : null);
          return;
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    } catch (e) { /* ignore */ }
  }

  function findMenuLabel(item, anchorLabel) {
    const els = Array.from(item.querySelectorAll('div, span'))
      .filter(el => (el.textContent || '').trim() === anchorLabel);
    if (els.length) return els[els.length - 1]; // 取最深层的纯文字节点（真实 X 是 span，harness 是 div.lbl）
    return Array.from(item.querySelectorAll('div, span'))
      .find(el => anchorLabel && (el.textContent || '').trim().includes(anchorLabel)) || null;
  }

  // 克隆 X 原生菜单项，保留全部 Tailwind 类，只换文字；原生项带图标时把图标换成下载箭头
  // ctx 在注入时快照，避免菜单 A 还开着时右键 B 导致 A 的点击用错推文
  function makeMenuItem(anchorItem, ctx, opts) {
    const requested = opts && opts.kind;
    const kind = requested === 'video' || requested === 'image' ? requested : 'gif';
    const meta = MENU_INJECT[kind];
    const item = anchorItem.cloneNode(true);
    item.removeAttribute('id');
    item.setAttribute('data-twgif-menu', meta.attr);

    const anchorLabel = (opts && opts.anchorLabel ? opts.anchorLabel : (anchorItem.textContent || '')).trim();
    const label = findMenuLabel(item, anchorLabel);
    if (label) label.textContent = meta.text;
    else item.textContent = meta.text;

    // 真实 X 的菜单项没有图标，此时保持纯文字；harness / 旧版菜单带 svg 时替换为下载箭头
    const oldIcon = item.querySelector('svg');
    if (oldIcon) oldIcon.replaceWith(downloadIconSVG());

    // hover：旧版 UI 手动补 data-highlighted 让 CSS 生效；
    // 新版 UI 用探测到的原生 hover 背景内联到注入项上（主题/新版改色都会自动跟随）
    const hoverState = opts && opts.hoverState;
    const applyHoverBg = () => {
      if (hoverState && hoverState.bg) item.style.backgroundColor = hoverState.bg;
    };
    const highlight = () => {
      item.setAttribute('data-highlighted', '');
      applyHoverBg();
    };
    const unhighlight = () => {
      item.removeAttribute('data-highlighted');
      item.style.backgroundColor = '';
    };
    const onHover = () => {
      highlight();
      try { prefetchForCtx(ctx); } catch (err) { /* ignore */ }
    };
    item.addEventListener('mouseenter', onHover);
    item.addEventListener('mouseleave', unhighlight);
    item.addEventListener('focus', onHover);
    item.addEventListener('blur', unhighlight);
    if (hoverState) {
      hoverState.watchers.push(() => {
        if (item.hasAttribute('data-highlighted')) applyHoverBg();
      });
    }

    item.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      // 先接管悬停预取，再触发菜单关闭/Escape，避免已被点击的任务被当成未接管预取取消
      pinCtxPrefetch(ctx);
      closeXMenu();
      stopMenuObservation();
      if (!ctx || !ctx.id) {
        toast('未找到推文信息', 3000);
        return;
      }
      if (kind === 'video') startVideoSave(ctx);
      else if (kind === 'image') enqueueImageJob(ctx);
      else enqueueGifJob(ctx);
    });
    item.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        item.click();
      }
    });

    return item;
  }

  function captureTheme(menu, item) {
    try {
      const ms = getComputedStyle(menu);
      const is = getComputedStyle(item);
      menuTheme = { bg: ms.backgroundColor, fg: is.color, border: ms.borderColor };
    } catch (e) {
      // ignore
    }
  }

  // 真实 X 菜单文案：GIF 为“复制 GIF 地址”，普通视频为“复制视频地址”；兼容英文界面
  const GIF_NATIVE_RE = /复制\s*GIF\s*(地址|链接)|copy\s+gif\s+(address|link)/i;
  const VIDEO_NATIVE_RE = /复制\s*视频\s*(地址|链接)|copy\s+video\s+(address|link)/i;
  const IMAGE_NATIVE_RE = /复制\s*图片\s*(地址|链接)|copy\s+image\s+(address|link)/i;

  function enhanceMenus() {
    if (!lastCtx) return false;
    let found = false;
    document.querySelectorAll('[role="menu"]').forEach(menu => {
      if (!isVisible(menu)) return;
      const items = Array.from(menu.querySelectorAll('[role="menuitem"]'));
      if (!items.length) return;
      found = true;
      const nativeItems = items.filter(it => !it.hasAttribute('data-twgif-menu'));
      if (!nativeItems.length) return;
      const gifNative = nativeItems.find(it => GIF_NATIVE_RE.test((it.textContent || '').trim())) || null;
      const videoNative = nativeItems.find(it => VIDEO_NATIVE_RE.test((it.textContent || '').trim())) || null;
      const imageNative = nativeItems.find(it => IMAGE_NATIVE_RE.test((it.textContent || '').trim())) || null;
      const isImageCtx = lastCtx.kind === 'image';
      const styleAnchor = isImageCtx
        ? (imageNative || nativeItems[0])
        : (gifNative || videoNative || nativeItems[0]);

      captureTheme(menu, styleAnchor);
      const hoverState = getMenuHoverState(menu);

      if (isImageCtx) {
        if (!menu.querySelector('[data-twgif-menu="image"]')) {
          const anchor = imageNative || nativeItems[0];
          const imageItem = makeMenuItem(anchor, lastCtx, {
            kind: 'image',
            anchorLabel: (anchor.textContent || '').trim(),
            hoverState,
          });
          anchor.insertAdjacentElement('afterend', imageItem);
        }
        startMenuHoverProbe(styleAnchor, hoverState);
        return;
      }

      const hasGif = !!menu.querySelector('[data-twgif-menu="1"]');
      const hasVideo = !!menu.querySelector('[data-twgif-menu="video"]');

      if (gifNative && !hasGif) {
        const gifItem = makeMenuItem(gifNative, lastCtx, {
          kind: 'gif',
          anchorLabel: (gifNative.textContent || '').trim(),
          hoverState,
        });
        gifNative.insertAdjacentElement('afterend', gifItem);
      }

      if (!hasVideo) {
        // GIF 菜单：排在“保存 GIF 图片”之后；普通视频菜单：排在“复制视频地址”之后；文案不识别时兜底第一个原生项
        const videoItem = makeMenuItem(styleAnchor, lastCtx, {
          kind: 'video',
          anchorLabel: (styleAnchor.textContent || '').trim(),
          hoverState,
        });
        if (gifNative) {
          const gifInjected = menu.querySelector('[data-twgif-menu="1"]');
          (gifInjected || gifNative).insertAdjacentElement('afterend', videoItem);
        } else if (videoNative) {
          videoNative.insertAdjacentElement('afterend', videoItem);
        } else {
          styleAnchor.insertAdjacentElement('afterend', videoItem);
        }
      }

      // 克隆完成后再探测原生 hover 背景，避免把临时 hover class 带进注入项
      startMenuHoverProbe(styleAnchor, hoverState);
    });
    if (found) menuSeen = true;
    return found;
  }

  function closeXMenu() {
    const targets = [document.activeElement, document, document.body];
    for (const t of targets) {
      if (!t || typeof t.dispatchEvent !== 'function') continue;
      t.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Escape', code: 'Escape', keyCode: 27, which: 27,
        bubbles: true, cancelable: true,
      }));
    }
  }

  document.addEventListener('contextmenu', e => {
    try {
      cancelHoverPrefetches();
      stopMenuObservation();
      const media = findMediaAtPoint(e.clientX, e.clientY, e.target);
      if (!media) {
        lastCtx = null;
        return;
      }

      // 每次右键都是新的一次菜单会话：清空 hover 背景缓存，重新按当前主题/UI 探测
      menuHoverStates = new WeakMap();
      const targets = collectTweetTargets(media.el);
      const primary = targets[0] || null;
      const isImage = media.kind === 'image';

      lastCtx = primary ? {
        kind: media.kind,
        id: primary.id,
        author: primary.author,
        candidates: targets,
        videoURL: isImage ? null : directVideoURL(media.el),
        imageURL: isImage ? directImageURL(media.el) : null,
        video: isImage ? null : media.el,
        image: isImage ? media.el : null,
      } : null;
      // 只在右键菜单会话期间启用 DOM 观察；无 DOM 直链时右键即预解析，菜单打开/悬停保存项期间把延迟藏起来
      if (lastCtx) {
        startMenuObservation();
        prefetchResolveForCtx(lastCtx);
      }
      setTimeout(enhanceMenus, 30);
      setTimeout(enhanceMenus, 150);
      setTimeout(enhanceMenus, 450);
    } catch (err) {
      console.error('[twgif] contextmenu', err);
    }
  }, true);

  // 未点击就关闭菜单时取消未接管的悬停预下载并停止观察：Escape、点菜单外区域、页面滚动、下一次右键
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      cancelHoverPrefetches();
      stopMenuObservation();
    }
  }, true);
  document.addEventListener('pointerdown', e => {
    const t = e.target;
    if (t && t.closest && t.closest('[data-twgif-menu]')) return;
    cancelHoverPrefetches();
    stopMenuObservation();
  }, true);
  window.addEventListener('scroll', e => {
    const t = e.target;
    if (t && t.closest && t.closest('[role="menu"]')) return;
    cancelHoverPrefetches();
    stopMenuObservation();
  }, true);
  window.addEventListener('pagehide', () => {
    cancelHoverPrefetches();
    stopMenuObservation();
  }, true);

  /* ==================== 进度提示 ==================== */

  let toastStackEl = null;
  let noticeCard = null;

  function isDarkColor(color) {
    const m = String(color || '').match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?/i);
    if (!m) return false;
    const alpha = m[4] === undefined ? 1 : parseFloat(m[4]);
    if (alpha < 0.5) return false;
    return 0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3]) < 128;
  }

  // 所有卡片共用的底部堆叠容器：卡片自上而下排列，容器锚定底部居中
  function ensureToastStack() {
    if (toastStackEl && toastStackEl.isConnected) return toastStackEl;
    toastStackEl = document.createElement('div');
    toastStackEl.id = 'twgif-toasts';
    toastStackEl.setAttribute('data-twgif-toasts', '1');
    toastStackEl.style.cssText = [
      'position:fixed;left:50%;bottom:48px;transform:translateX(-50%);',
      'z-index:2147483647;display:flex;flex-direction:column;gap:8px;',
      'align-items:center;pointer-events:none;',
    ].join('');
    document.body.appendChild(toastStackEl);
    return toastStackEl;
  }

  function applyCardTheme(card) {
    const bg = menuTheme && menuTheme.bg && menuTheme.bg !== 'rgba(0, 0, 0, 0)'
      ? menuTheme.bg : '#ffffff';
    const fg = menuTheme && menuTheme.fg ? menuTheme.fg : '#0f1419';
    const bd = menuTheme && menuTheme.border ? menuTheme.border : 'rgba(0,0,0,0.15)';

    card.el.style.background = bg;
    card.el.style.color = fg;
    card.el.style.border = '1px solid ' + bd;
    card.trackEl.style.background = isDarkColor(bg)
      ? 'rgba(255,255,255,0.18)'
      : 'rgba(15,20,25,0.10)';
  }

  // 每个任务一张独立卡片；opts.id 用于单例通知卡（#twgif-toast），opts.job 用于任务卡
  function createToastCard(opts) {
    const o = opts || {};
    const el = document.createElement('div');
    if (o.id) el.id = o.id;
    el.setAttribute('data-twgif-toast', '1');
    el.setAttribute('data-mode', 'hidden');
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    if (o.job) {
      el.setAttribute('data-twgif-job', String(o.job));
      el.setAttribute('data-state', 'queued');
    }
    el.style.cssText = [
      'box-sizing:border-box;min-width:240px;max-width:min(360px,80vw);',
      'padding:10px 14px 12px;border-radius:16px;',
      'box-shadow:0 4px 14px rgba(0,0,0,.18);',
      'pointer-events:none;opacity:1;transition:opacity .22s ease;',
      'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;',
      'font-size:13px;font-weight:500;line-height:17px;',
    ].join('');

    const row = document.createElement('div');
    row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:12px;min-width:0;';

    const labelEl = document.createElement('span');
    labelEl.style.cssText = 'flex:1 1 auto;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';

    const pctEl = document.createElement('span');
    pctEl.style.cssText = 'flex:0 0 auto;display:none;opacity:.65;font-variant-numeric:tabular-nums;';

    row.appendChild(labelEl);
    row.appendChild(pctEl);

    const trackEl = document.createElement('div');
    trackEl.setAttribute('role', 'progressbar');
    trackEl.setAttribute('aria-valuemin', '0');
    trackEl.setAttribute('aria-valuemax', '100');
    trackEl.style.cssText = [
      'position:relative;display:none;height:4px;margin-top:8px;',
      'border-radius:9999px;overflow:hidden;',
    ].join('');

    const fillEl = document.createElement('div');
    fillEl.style.cssText = [
      'height:100%;width:0%;border-radius:9999px;background:#1d9bf0;',
      'will-change:transform;',
    ].join('');
    trackEl.appendChild(fillEl);

    el.appendChild(row);
    el.appendChild(trackEl);

    const card = { el, labelEl, pctEl, trackEl, fillEl, anim: null, timer: null };

    card.stopAnim = () => {
      if (!card.anim) return;
      try { card.anim.cancel(); } catch (e) { /* ignore */ }
      card.anim = null;
    };

    // progress: 省略/null → 不显示进度条；'indeterminate' → 不定进度滑动；0–100 → 百分比进度条
    card.set = (text, progress) => {
      applyCardTheme(card);
      card.labelEl.textContent = text;

      if (typeof progress === 'number' && isFinite(progress)) {
        const pct = Math.max(0, Math.min(100, Math.round(progress)));
        el.dataset.mode = 'determinate';
        trackEl.style.display = 'block';
        trackEl.setAttribute('aria-valuenow', String(pct));
        card.stopAnim();
        fillEl.style.transform = 'none';
        fillEl.style.width = pct + '%';
        pctEl.textContent = pct + '%';
        pctEl.style.display = '';
      } else if (progress === 'indeterminate') {
        el.dataset.mode = 'indeterminate';
        trackEl.style.display = 'block';
        trackEl.removeAttribute('aria-valuenow');
        pctEl.style.display = 'none';
        pctEl.textContent = '';
        fillEl.style.width = '35%';
        if (!card.anim && typeof fillEl.animate === 'function') {
          card.anim = fillEl.animate(
            [{ transform: 'translateX(-100%)' }, { transform: 'translateX(290%)' }],
            { duration: 1100, iterations: Infinity, easing: 'ease-in-out' }
          );
        }
      } else {
        el.dataset.mode = 'hidden';
        trackEl.style.display = 'none';
        trackEl.removeAttribute('aria-valuenow');
        pctEl.style.display = 'none';
        pctEl.textContent = '';
        card.stopAnim();
        fillEl.style.transform = 'none';
        fillEl.style.width = '0%';
      }

      el.style.display = 'block';
      el.style.opacity = '1';
      clearTimeout(card.timer);
      card.timer = null;
    };

    // remove=true 用于任务卡：淡出后从堆叠里移除，避免卡片越积越多
    card.hideAfter = (ms, remove) => {
      clearTimeout(card.timer);
      card.timer = setTimeout(() => {
        el.style.opacity = '0';
        card.timer = setTimeout(() => {
          el.style.display = 'none';
          if (remove) el.remove();
        }, 220);
      }, ms);
    };

    ensureToastStack().appendChild(el);
    return card;
  }

  function ensureNoticeCard() {
    if (noticeCard && noticeCard.el.isConnected) return noticeCard;
    noticeCard = createToastCard({ id: 'twgif-toast' });
    return noticeCard;
  }

  // 一次性提示（未找到推文 / 队列已满等），复用单例 #twgif-toast，行为与旧版一致
  function toast(text, hideAfterMs, progress) {
    const card = ensureNoticeCard();
    card.set(text, progress);
    if (hideAfterMs) card.hideAfter(hideAfterMs, false);
  }

  function hideNotice() {
    if (noticeCard) noticeCard.hideAfter(0, false);
  }

  /* ==================== 画质选择 ==================== */

  // 普通视频多码率变体时弹出画质面板；返回选中的变体对象，取消/Esc/点遮罩返回 null
  function showQualityPicker(variants) {
    return new Promise(resolve => {
      const bg = menuTheme && menuTheme.bg && menuTheme.bg !== 'rgba(0, 0, 0, 0)'
        ? menuTheme.bg : '#ffffff';
      const fg = menuTheme && menuTheme.fg ? menuTheme.fg : '#0f1419';
      const bd = menuTheme && menuTheme.border ? menuTheme.border : 'rgba(0,0,0,0.15)';
      const dark = isDarkColor(bg);
      const itemBg = dark ? 'rgba(255,255,255,0.07)' : 'rgba(15,20,25,0.045)';
      const itemHover = dark ? 'rgba(255,255,255,0.14)' : 'rgba(15,20,25,0.09)';
      const muted = dark ? 'rgba(231,233,234,0.68)' : 'rgba(15,20,25,0.6)';

      const overlay = document.createElement('div');
      overlay.setAttribute('data-twgif-quality-picker', '1');
      overlay.style.cssText = [
        'position:fixed;inset:0;z-index:2147483646;display:flex;align-items:center;justify-content:center;',
        'padding:16px;box-sizing:border-box;background:rgba(0,0,0,0.35);',
      ].join('');

      const panel = document.createElement('div');
      panel.setAttribute('role', 'dialog');
      panel.setAttribute('aria-modal', 'true');
      panel.setAttribute('aria-label', '选择视频画质');
      panel.setAttribute('data-twgif-quality-panel', '1');
      panel.style.cssText = [
        'box-sizing:border-box;width:min(420px,100%);max-height:min(80vh,600px);overflow:auto;',
        `background:${bg};color:${fg};border:1px solid ${bd};border-radius:16px;padding:14px;`,
        'box-shadow:0 12px 32px rgba(0,0,0,.28);',
        'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;',
      ].join('');

      const title = document.createElement('div');
      title.textContent = '选择视频画质';
      title.style.cssText = 'font-size:15px;font-weight:700;line-height:20px;margin:2px 4px 10px;';
      panel.appendChild(title);

      let done = false;
      const onKey = e => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          finish(null);
        }
      };
      const finish = value => {
        if (done) return;
        done = true;
        document.removeEventListener('keydown', onKey, true);
        overlay.remove();
        resolve(value);
      };
      document.addEventListener('keydown', onKey, true);
      overlay.addEventListener('click', e => {
        if (e.target === overlay) finish(null);
      });

      const list = document.createElement('div');
      list.setAttribute('role', 'listbox');
      list.setAttribute('aria-label', '视频画质列表');
      list.style.cssText = 'display:flex;flex-direction:column;gap:8px;';

      variants.forEach((v, idx) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.setAttribute('role', 'option');
        btn.setAttribute('data-twgif-quality', String(idx));
        btn.setAttribute('data-twgif-quality-url', v.url);
        btn.setAttribute('data-twgif-quality-bitrate', String(v.bitrate || 0));
        btn.setAttribute('data-twgif-quality-size', String(Math.round(v.sizeBytes || 0)));
        if (idx === 0) btn.setAttribute('data-twgif-quality-best', '1');
        btn.style.cssText = [
          'display:flex;flex-direction:column;align-items:flex-start;gap:3px;width:100%;box-sizing:border-box;',
          'appearance:none;-webkit-appearance:none;margin:0;font:inherit;text-align:left;cursor:pointer;',
          `border:1px solid ${idx === 0 ? '#1d9bf0' : bd};background:${itemBg};color:${fg};`,
          'border-radius:12px;padding:10px 12px;',
        ].join('');

        const top = document.createElement('div');
        top.style.cssText = 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;width:100%;';
        const q = document.createElement('span');
        q.textContent = v.quality || '视频';
        q.style.cssText = 'font-size:14px;font-weight:700;line-height:18px;';
        top.appendChild(q);
        if (idx === 0) {
          const badge = document.createElement('span');
          badge.textContent = '最高画质';
          badge.style.cssText = [
            'font-size:11px;line-height:15px;font-weight:600;padding:1px 7px;border-radius:9999px;',
            'background:#1d9bf0;color:#fff;',
          ].join('');
          top.appendChild(badge);
        }

        const meta = document.createElement('div');
        const parts = [];
        if (v.width && v.height) parts.push(v.width + '×' + v.height);
        if (v.bitrate > 0) parts.push((v.bitrate / 1e6).toFixed(1) + ' Mbps');
        parts.push(v.sizeBytes > 0 ? '预计约 ' + formatEstimatedSize(v.sizeBytes) : '体积未知');
        meta.textContent = parts.join(' · ');
        meta.style.cssText = 'font-size:12px;line-height:16px;color:' + muted + ';';

        btn.appendChild(top);
        btn.appendChild(meta);
        btn.addEventListener('mouseenter', () => { btn.style.background = itemHover; });
        btn.addEventListener('mouseleave', () => { btn.style.background = itemBg; });
        btn.addEventListener('focus', () => { btn.style.background = itemHover; });
        btn.addEventListener('blur', () => { btn.style.background = itemBg; });
        btn.addEventListener('click', e => {
          e.preventDefault();
          e.stopPropagation();
          finish(v);
        });
        list.appendChild(btn);
      });
      panel.appendChild(list);

      const cancel = document.createElement('button');
      cancel.type = 'button';
      cancel.setAttribute('data-twgif-quality-cancel', '1');
      cancel.textContent = '取消';
      cancel.style.cssText = [
        'display:block;width:100%;box-sizing:border-box;margin-top:10px;padding:9px 12px;',
        `border:1px solid ${bd};border-radius:9999px;background:transparent;color:${fg};`,
        'font:inherit;font-size:13px;font-weight:600;cursor:pointer;',
      ].join('');
      cancel.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        finish(null);
      });
      panel.appendChild(cancel);

      overlay.appendChild(panel);
      document.body.appendChild(overlay);
    });
  }

  // 不在点击保存时直接入队视频任务：先解析候选，单画质直接下载，多画质弹面板
  async function resolveVideoCandidates(ctx) {
    const rawCandidates = Array.isArray(ctx.candidates) && ctx.candidates.length
      ? ctx.candidates
      : [{ id: ctx.id, author: ctx.author }];
    const candidates = rawCandidates.filter(c => c && c.id);
    let lastErr = null;
    for (const cand of candidates) {
      try {
        const info = await resolveMediaCached(cand.id);
        return { info, candidate: cand };
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr || new Error('这条推文没有视频/GIF');
  }

  async function startVideoSave(ctx) {
    if (!ctx || !ctx.id) {
      toast('未找到推文信息', 3000);
      return;
    }
    // GIF 推文 / 已有 DOM 直链：只有单一源视频，不弹画质
    if (ctxLiveVideoURL(ctx)) {
      enqueueVideoJob(ctx);
      return;
    }
    toast('正在获取画质…', 0, 'indeterminate');
    let resolved;
    try {
      resolved = await resolveVideoCandidates(ctx);
    } catch (err) {
      hideNotice();
      toast('保存失败：' + String((err && err.message) || err), 5000);
      return;
    }
    hideNotice();
    const info = resolved.info;
    const candidate = resolved.candidate;
    let details = [];
    if (Array.isArray(info.variantDetails) && info.variantDetails.length) {
      details = info.variantDetails.slice();
    } else {
      const urls = (info.variants && info.variants.length) ? info.variants : [info.url];
      details = urls.map((url, i) => ({
        url,
        bitrate: 0,
        width: 0,
        height: 0,
        durationMs: 0,
        quality: urls.length > 1 ? (i === 0 ? '高码率' : '较低码率') : '视频',
        sizeBytes: 0,
      }));
    }
    const target = { id: String(candidate.id), author: cleanAuthor(candidate.author) };
    let chosen = details[0];
    if (details.length > 1) {
      if (videoQualityPref === 'ask') {
        chosen = await showQualityPicker(details);
        if (!chosen) return;
      } else {
        chosen = pickVariantByPreference(details, videoQualityPref) || details[0];
      }
    }
    const jobCtx = Object.assign({}, ctx, {
      id: target.id,
      author: target.author,
      videoURL: chosen.url,
    });
    enqueueVideoJob(jobCtx);
  }

  /* ==================== 下载任务 ==================== */

  const MAX_JOBS = 2;        // 同时运行的任务数
  const MAX_QUEUE = 10;      // 排队上限，防止连点堆内存
  const activeJobs = new Set();
  const jobQueue = [];
  let jobSeq = 0;

  function syncQueueCards() {
    for (let i = 0; i < jobQueue.length; i++) {
      jobQueue[i].card.set('排队中 · 前面还有 ' + (i + 1) + ' 个任务', null);
    }
  }

  function pumpJobs() {
    while (activeJobs.size < MAX_JOBS && jobQueue.length) {
      const job = jobQueue.shift();
      activeJobs.add(job);
      job.card.el.setAttribute('data-state', 'running');
      runJob(job);
    }
    syncQueueCards();
  }

  function enqueueJob(ctx, type) {
    if (!ctx || !ctx.id) {
      toast('未找到推文信息', 3000);
      return null;
    }
    if (activeJobs.size + jobQueue.length >= MAX_JOBS + MAX_QUEUE) {
      toast('任务队列已满，请稍候', 2500);
      return null;
    }

    const seq = ++jobSeq;
    const job = { seq, ctx, type, card: createToastCard({ job: seq }) };
    job.card.el.setAttribute('data-job-type', type);
    job.card.set('排队中…', null);
    jobQueue.push(job);
    pumpJobs();
    return job;
  }

  function enqueueGifJob(ctx) { return enqueueJob(ctx, 'gif'); }
  function enqueueVideoJob(ctx) { return enqueueJob(ctx, 'video'); }
  function enqueueImageJob(ctx) { return enqueueJob(ctx, 'image'); }

  // 兼容旧入口（测试与外部调用）
  function runGifJob(ctx) {
    return enqueueGifJob(ctx);
  }

  function runVideoJob(ctx) {
    return enqueueVideoJob(ctx);
  }

  function runImageJob(ctx) {
    return enqueueImageJob(ctx);
  }

  async function runJob(job) {
    const ctx = job.ctx;
    const card = job.card;
    let target = { id: ctx.id, author: cleanAuthor(ctx.author) };
    let objectURL = null;

    const downloadVideo = async url => {
      card.set('正在下载视频…', 0);
      const entry = startDownloadEntry(url, { pinned: true });
      entry.pinned = true;
      const unsub = subscribeDownload(entry, (loaded, total) => {
        if (total > 0) card.set('正在下载视频…', loaded / total * 100);
        else card.set('正在下载视频…', 'indeterminate');
      });
      try {
        return await entry.promise;
      } finally {
        unsub();
      }
    };

    try {
      if (job.type === 'image') {
        const imageURL = ctxLiveImageURL(ctx);
        if (!imageURL) throw new Error('未找到图片地址');
        card.set('正在下载图片…', 0);
        const downloaded = await downloadImage(imageURL, (loaded, total) => {
          card.set('正在下载图片…', total > 0 ? loaded / total * 100 : 'indeterminate');
        });
        const mime = downloaded.mime;
        const filename = target.author + '_' + target.id + '.' + extensionForImageMime(mime);
        const saved = imageSaveCfg.enabled;
        if (saved) await saveBlob(new Blob([downloaded.buffer], { type: mime }), filename);
        if (copyCfg.enabled) card.set('正在处理图片…', 'indeterminate');
        const copyResult = copyCfg.enabled ? await copyImageToClipboard(downloaded.buffer, mime, filename) : null;
        const copied = !!(copyResult && copyResult.ok);
        card.el.setAttribute('data-saved', saved ? 'saved' : 'skipped');
        card.el.setAttribute('data-clipboard', copyCfg.enabled ? (copied ? 'copied' : 'failed') : 'off');
        card.el.setAttribute('data-clipboard-formats', copied ? copyResult.formats.join('+') : 'none');

        let doneText;
        let doneOk = true;
        if (copied) {
          doneText = saved ? '已保存 ' + filename + ' · 已复制' : '已复制 ' + filename;
        } else if (saved) {
          doneText = '已保存 ' + filename;
        } else if (copyCfg.enabled) {
          doneText = '复制失败：' + filename + '（未保存文件）';
          doneOk = false;
          console.warn('[twgif] 图片剪贴板复制失败，且保存图片已关闭');
        } else {
          doneText = '已下载 ' + filename + '（保存与复制均已关闭）';
        }
        card.set(doneText, null);
        card.el.setAttribute('data-state', doneOk ? 'done' : 'failed');
        card.hideAfter(doneOk ? 3000 : 5000, true);
        return;
      }

      let videoBuffer = null;

      // 点击时再读一次 DOM：右键瞬间引用卡片可能还在懒加载，src/poster 稍后才就绪
      const liveVideoURL = ctxLiveVideoURL(ctx);
      if (liveVideoURL) {
        // 有 DOM 直链时直接下载，复用悬停时已经预取/已完成的下载；省掉 tweet-result 接口
        try {
          videoBuffer = await downloadVideo(liveVideoURL);
        } catch (err) {
          if (isSizeLimitError(err)) throw err;
          console.warn('[twgif] 直链下载失败，回退接口解析', err);
        }
      }

      if (!videoBuffer) {
        card.set('正在解析…', 'indeterminate');
        const resolved = await resolveVideoCandidates(ctx);
        const mediaInfo = resolved.info;
        const candidate = resolved.candidate;
        target = { id: String(candidate.id), author: cleanAuthor(candidate.author) };

        let variants = (mediaInfo.variants && mediaInfo.variants.length)
          ? mediaInfo.variants.slice()
          : [mediaInfo.url];
        let lastDlErr = null;
        for (let i = 0; i < variants.length && !videoBuffer; i++) {
          try {
            videoBuffer = await downloadVideo(variants[i]);
          } catch (err) {
            lastDlErr = err;
            if (isSizeLimitError(err)) throw err;
            if (!isRetryableDownloadError(err)) throw err;
          }
        }
        if (!videoBuffer) {
          // URL 过期或全部变体 403：重新解析一次拿新地址，跳过已试过的 URL
          try {
            const tried = new Set(variants);
            const fresh = await resolveMediaFresh(candidate.id);
            const freshVariants = ((fresh.variants && fresh.variants.length) ? fresh.variants : [fresh.url])
              .filter(u => !tried.has(u));
            for (let i = 0; i < freshVariants.length && !videoBuffer; i++) {
              try {
                videoBuffer = await downloadVideo(freshVariants[i]);
              } catch (err) {
                lastDlErr = err;
                if (isSizeLimitError(err)) throw err;
                if (!isRetryableDownloadError(err)) throw err;
              }
            }
          } catch (err) {
            if (isSizeLimitError(err)) throw err;
            if (!lastDlErr) lastDlErr = err;
          }
        }
        if (!videoBuffer) throw lastDlErr || new Error('这条推文没有视频/GIF');
      }

      const videoBlob = new Blob([videoBuffer], { type: 'video/mp4' });
      if (videoBlob.size > cfg.maxMB * 1024 * 1024) {
        throw new Error('视频超过 ' + cfg.maxMB + 'MB 限制');
      }

      // 保存视频：直接下载源 mp4，不转码、不写剪贴板（不受 GIF 保存/复制开关影响）
      if (job.type === 'video') {
        const filename = target.author + '_' + target.id + '.mp4';
        await saveBlob(videoBlob, filename);
        card.el.setAttribute('data-saved', 'saved');
        card.el.setAttribute('data-clipboard', 'off');
        card.el.setAttribute('data-clipboard-formats', 'none');
        card.set('已保存 ' + filename, null);
        card.el.setAttribute('data-state', 'done');
        card.hideAfter(3000, true);
        return;
      }

      objectURL = URL.createObjectURL(videoBlob);
      const gif = await videoToGif(objectURL, (stage, done, total) => {
        if (stage === 'palette') {
          card.set('正在取色…', done / total * 100);
        } else {
          card.set('正在生成 GIF…', done / total * 100);
        }
      }, { cooperative: activeJobs.size > 1 });

      const filename = target.author + '_' + target.id + '.gif';
      const saved = saveCfg.enabled;
      if (saved) await saveBlob(new Blob([gif], { type: 'image/gif' }), filename);
      const copyResult = copyCfg.enabled ? await copyGifToClipboard(gif, filename) : null;
      const copied = !!(copyResult && copyResult.ok);
      card.el.setAttribute('data-saved', saved ? 'saved' : 'skipped');
      card.el.setAttribute('data-clipboard', copyCfg.enabled ? (copied ? 'copied' : 'failed') : 'off');
      card.el.setAttribute('data-clipboard-formats', copied ? copyResult.formats.join('+') : 'none');

      let doneText;
      let doneOk = true;
      if (copied) {
        doneText = saved ? '已保存 ' + filename + ' · 已复制' : '已复制 ' + filename;
      } else if (saved) {
        doneText = '已保存 ' + filename;
      } else if (copyCfg.enabled) {
        // 既不保存文件，剪贴板也没写进去：明确告知用户这次什么都没拿到
        doneText = '复制失败：' + filename + '（未保存文件）';
        doneOk = false;
        console.warn('[twgif] 剪贴板复制失败，且保存文件已关闭');
      } else {
        doneText = '已生成 ' + filename + '（保存与复制均已关闭）';
      }
      card.set(doneText, null);
      card.el.setAttribute('data-state', doneOk ? 'done' : 'failed');
      card.hideAfter(doneOk ? 3000 : 5000, true);
    } catch (err) {
      console.error('[twgif]', err);
      card.set((job.type === 'gif' ? '生成失败：' : '保存失败：') + String((err && err.message) || err), null);
      card.el.setAttribute('data-state', 'failed');
      card.hideAfter(5000, true);
    } finally {
      if (objectURL) URL.revokeObjectURL(objectURL);
      activeJobs.delete(job);
      pumpJobs();
    }
  }

  /* ==================== 设置 ==================== */

  function setAutoCopy(enabled) {
    copyCfg.enabled = !!enabled;
    GM_setValue('twgif.copy', { enabled: copyCfg.enabled });
  }

  function setSaveFile(enabled) {
    saveCfg.enabled = !!enabled;
    GM_setValue('twgif.save', { enabled: saveCfg.enabled });
  }

  function setImageSaveFile(enabled) {
    imageSaveCfg.enabled = !!enabled;
    GM_setValue('twgif.imageSave', { enabled: imageSaveCfg.enabled });
  }

  GM_registerMenuCommand('切换自动复制到剪贴板', () => {
    setAutoCopy(!copyCfg.enabled);
    alert('生成后自动复制到剪贴板：' + (copyCfg.enabled ? '已开启' : '已关闭'));
  });

  GM_registerMenuCommand('切换保存 GIF 文件', () => {
    setSaveFile(!saveCfg.enabled);
    alert('生成后保存 GIF 文件：' + (saveCfg.enabled ? '已开启' : '已关闭'));
  });

  GM_registerMenuCommand('切换保存图片文件', () => {
    setImageSaveFile(!imageSaveCfg.enabled);
    alert('生成后保存图片文件：' + (imageSaveCfg.enabled ? '已开启' : '已关闭'));
  });

  GM_registerMenuCommand('设置默认视频画质', () => {
    const keys = Object.keys(VIDEO_QUALITY_MODES);
    const cur = videoQualityPref;
    const lines = keys.map((k, i) =>
      (i + 1) + '. ' + VIDEO_QUALITY_MODES[k] + (k === cur ? '（当前）' : '')).join('\n');
    const ans = prompt('默认视频画质（输入序号或名称；每次询问=弹窗选择）\n' + lines,
      String(keys.indexOf(cur) + 1));
    if (ans === null) return;
    const raw = String(ans).trim();
    let key = null;
    if (/^\d+$/.test(raw)) {
      const idx = Number(raw) - 1;
      if (idx >= 0 && idx < keys.length) key = keys[idx];
    } else {
      const lower = raw.toLowerCase();
      key = keys.find(k => k === raw || VIDEO_QUALITY_MODES[k] === raw ||
        VIDEO_QUALITY_MODES[k].toLowerCase() === lower) || null;
    }
    if (!key) {
      alert('无效选项，保持：' + VIDEO_QUALITY_MODES[videoQualityPref]);
      return;
    }
    setVideoQualityPref(key);
    alert('默认视频画质：' + VIDEO_QUALITY_MODES[videoQualityPref]);
  });

  GM_registerMenuCommand('设置 GIF 参数', () => {
    const w = parseInt(prompt('GIF 宽度（像素，建议 320–720）', String(cfg.width)), 10);
    if (!w || w < 80) return;
    const f = parseInt(prompt('帧率（建议 8–20）', String(cfg.fps)), 10);
    if (!f || f < 2) return;
    const s = parseFloat(prompt('最长截取秒数', String(cfg.maxSeconds)));
    if (!s || s <= 0) return;
    const m = parseFloat(prompt('视频体积上限（MB）', String(cfg.maxMB)));
    if (!m || m <= 0) return;

    cfg = {
      width: Math.min(1080, w),
      fps: Math.min(30, f),
      maxSeconds: Math.min(60, s),
      maxMB: Math.min(500, m),
    };
    GM_setValue('twgif.config', cfg);
    alert('已保存：' + cfg.width + 'px / ' + cfg.fps + 'fps / ' + cfg.maxSeconds + 's');
  });

  /* ==================== 启动 ==================== */

  if (typeof window !== 'undefined' && window.__TWGIF_TEST__) {
    window.__twgif = {
      resolveMediaURL,
      resolveMediaInfo,
      getSignature,
      directVideoURL,
      directImageURL,
      isTweetImage,
      imageBufferToPngBlob,
      copyImageToClipboard,
      prefetchResolveForCtx,
      prefetchForCtx,
      pinCtxPrefetch,
      cancelHoverPrefetches,
      clearCaches() {
        cancelHoverPrefetches();
        for (const e of Array.from(downloadEntries.values())) {
          if (e.cleanupTimer) { clearTimeout(e.cleanupTimer); e.cleanupTimer = null; }
          if (e.status === 'running') abortDownloadEntry(e);
          else evictDownloadEntry(e);
        }
        downloadEntries.clear();
        resolveCache.clear();
      },
      downloadEntryState: url => {
        const e = downloadEntries.get(url);
        return e ? { status: e.status, loaded: e.loaded, total: e.total, pinned: e.pinned } : null;
      },
      cacheSizes: () => ({ resolve: resolveCache.size, download: downloadEntries.size }),
      videoToGif,
      quantize,
      makeMapper,
      GifWriter,
      lzwEncode,
      parseStatusLink,
      collectTweetTargets,
      enhanceMenus,
      runGifJob,
      enqueueGifJob,
      runVideoJob,
      enqueueVideoJob,
      runImageJob,
      enqueueImageJob,
      startVideoSave,
      showQualityPicker,
      formatEstimatedSize,
      VIDEO_QUALITY_MODES,
      getVideoQuality: getVideoQualityPref,
      setVideoQuality: setVideoQualityPref,
      pickVariantByPreference,
      toast,
      gifClipboardHtml,
      copyGifToClipboard,
      isAutoCopyEnabled: () => copyCfg.enabled,
      isSaveFileEnabled: () => saveCfg.enabled,
      isImageSaveFileEnabled: () => imageSaveCfg.enabled,
      MAX_JOBS,
      activeJobCount: () => activeJobs.size,
      queuedJobCount: () => jobQueue.length,
      get cfg() { return cfg; },
      get lastCtx() { return lastCtx; },
    };
  }

  let menuTimer = null;
  let menuObserverActive = false;
  let menuSeen = false;
  let menuFallbackTimer = null;

  const menuObserver = new MutationObserver(() => {
    if (!lastCtx || menuTimer) return;
    menuTimer = setTimeout(() => {
      menuTimer = null;
      const found = enhanceMenus();
      if (menuSeen && !found) stopMenuObservation();
    }, 60);
  });

  function startMenuObservation() {
    if (!menuObserverActive) {
      menuObserver.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['data-open'],
      });
      menuObserverActive = true;
    }
    menuSeen = false;
    if (menuFallbackTimer) clearTimeout(menuFallbackTimer);
    menuFallbackTimer = setTimeout(() => {
      menuFallbackTimer = null;
      if (!menuSeen) stopMenuObservation();
    }, 3000);
  }

  function stopMenuObservation() {
    if (menuObserverActive) {
      menuObserver.disconnect();
      menuObserverActive = false;
    }
    if (menuTimer) {
      clearTimeout(menuTimer);
      menuTimer = null;
    }
    if (menuFallbackTimer) {
      clearTimeout(menuFallbackTimer);
      menuFallbackTimer = null;
    }
  }
})();
