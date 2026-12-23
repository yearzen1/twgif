// ==UserScript==
// @name         X 推文转 GIF
// @namespace    https://github.com/yearzen1/twgif
// @version      0.11.0
// @description  在 X 的推文图片/GIF/视频右键菜单里添加“保存图片”“保存 GIF 图片”和“保存视频”：图片/GIF 默认写入剪贴板（可选择保存文件），视频直接保存 mp4
// @author       yearzen1
// @license      MIT
// @match        https://x.com/*
// @match        https://twitter.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_download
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

(() => {
  // src/config.js
  var DEFAULTS = { width: 480, fps: 12, maxSeconds: 10, maxMB: 80 };
  var cfg = Object.assign({}, DEFAULTS, GM_getValue("twgif.config", {}));
  function getCfg() {
    return cfg;
  }
  function setCfg(next) {
    cfg = next;
    return cfg;
  }
  var storedCopy = GM_getValue("twgif.copy", null);
  var copyCfg = { enabled: !storedCopy || storedCopy.enabled !== false };
  var storedSave = GM_getValue("twgif.save", null);
  var saveCfg = { enabled: !!(storedSave && storedSave.enabled === true) };
  var storedImageSave = GM_getValue("twgif.imageSave", null);
  var imageSaveCfg = { enabled: !!(storedImageSave && storedImageSave.enabled === true) };
  var VIDEO_QUALITY_MODES = {
    ask: "每次询问",
    best: "最高画质",
    "1080": "1080p",
    "720": "720p",
    "480": "480p",
    lowest: "最低画质"
  };
  var videoQualityPref = (() => {
    const stored = GM_getValue("twgif.videoQuality", "ask");
    return Object.prototype.hasOwnProperty.call(VIDEO_QUALITY_MODES, stored) ? stored : "ask";
  })();
  function getVideoQualityPref() {
    return videoQualityPref;
  }
  function setVideoQualityPref(pref) {
    const key = String(pref);
    videoQualityPref = Object.prototype.hasOwnProperty.call(VIDEO_QUALITY_MODES, key) ? key : "ask";
    GM_setValue("twgif.videoQuality", videoQualityPref);
    return videoQualityPref;
  }
  function setAutoCopy(enabled) {
    copyCfg.enabled = !!enabled;
    GM_setValue("twgif.copy", { enabled: copyCfg.enabled });
  }
  function setSaveFile(enabled) {
    saveCfg.enabled = !!enabled;
    GM_setValue("twgif.save", { enabled: saveCfg.enabled });
  }
  function setImageSaveFile(enabled) {
    imageSaveCfg.enabled = !!enabled;
    GM_setValue("twgif.imageSave", { enabled: imageSaveCfg.enabled });
  }
  function isAutoCopyEnabled() {
    return copyCfg.enabled;
  }
  function isSaveFileEnabled() {
    return saveCfg.enabled;
  }
  function isImageSaveFileEnabled() {
    return imageSaveCfg.enabled;
  }

  // src/net/gm.js
  function gmRequest(opts) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        timeout: 18e4,
        ...opts,
        onload: resolve,
        onerror: () => reject(new Error("网络请求失败")),
        ontimeout: () => reject(new Error("请求超时"))
      });
    });
  }
  function rawGmRequest(opts) {
    let handle = null;
    let settled = false;
    let rejectFn = null;
    let abortReason = null;
    const promise = new Promise((resolve, reject) => {
      rejectFn = reject;
      const finishResolve = (res) => {
        if (settled) return;
        settled = true;
        resolve(res);
      };
      const finishReject = (err) => {
        if (settled) return;
        settled = true;
        reject(err);
      };
      try {
        const reqOpts = {
          timeout: 18e4,
          ...opts,
          onload: (res) => finishResolve(res),
          onerror: () => finishReject(new Error("网络请求失败")),
          ontimeout: () => finishReject(new Error("请求超时")),
          onabort: () => finishReject(abortReason || new Error("已取消"))
        };
        if (opts.onprogress) {
          const userProgress = opts.onprogress;
          reqOpts.onprogress = (e) => {
            if (!settled) userProgress(e);
          };
        }
        handle = GM_xmlhttpRequest(reqOpts);
      } catch (err) {
        finishReject(err);
      }
    });
    return {
      promise,
      abort(reason) {
        abortReason = reason || new Error("已取消");
        if (settled) return;
        try {
          if (handle && typeof handle.abort === "function") handle.abort();
        } catch (e) {
        }
        if (!settled) {
          settled = true;
          rejectFn(abortReason);
        }
      }
    };
  }

  // src/api/tweet-media.js
  function getSignature(id) {
    let seed = 9;
    for (const c of id) seed = Math.imul(seed ^ c.charCodeAt(0), 9 ** 9);
    seed ^= seed >>> 9;
    const rand = () => {
      let h = seed += 1831565813;
      h = Math.imul(h ^ h >>> 15, h | 1);
      h ^= h + Math.imul(h ^ h >>> 7, h | 61);
      return ((h ^ h >>> 14) >>> 0) / 2 ** 32;
    };
    const byte = () => Math.floor(rand() * 256);
    const range = (lo, hi) => Number((byte() * (hi - lo) / 255 + lo).toFixed(2));
    const params = {};
    for (let i = 0; i < range(4, 10); i++) {
      const name = rand().toString(36).slice(2, 8);
      const digits = String(Number(id) * byte()).slice(-range(7, 15)).split("e")[0] || "-1";
      const reversed = [...digits].reverse().join("").replace(/0/g, "");
      params[name] = (Number(reversed) * Math.PI).toString(36).replace(".", "8");
    }
    return params;
  }
  function resolutionFromVariant(v) {
    let width = Number(v && v.width) || 0;
    let height = Number(v && v.height) || 0;
    if (!width || !height) {
      const m = String(v && v.url || "").match(/\/(\d{2,5})x(\d{2,5})(?:[/?#]|$)/);
      if (m) {
        width = Number(m[1]) || 0;
        height = Number(m[2]) || 0;
      }
    }
    return { width, height };
  }
  function qualityLabelForVariant(v) {
    const { width, height } = resolutionFromVariant(v);
    if (width && height) return Math.min(width, height) + "p";
    const bitrate = Number(v && v.bitrate) || 0;
    return bitrate > 0 ? Math.round(bitrate / 1e3) + " kbps" : "视频";
  }
  function estimateVariantSize(v, durationMs) {
    const bitrate = Number(v && v.bitrate) || 0;
    if (!(bitrate > 0) || !(durationMs > 0)) return 0;
    return bitrate * durationMs / 8e3;
  }
  function formatEstimatedSize(bytes) {
    if (!(bytes > 0)) return "";
    if (bytes >= 1024 * 1024) {
      const mb = bytes / (1024 * 1024);
      return (mb >= 100 ? mb.toFixed(0) : mb.toFixed(1)) + " MB";
    }
    return Math.max(1, Math.round(bytes / 1024)) + " KB";
  }
  function pickVariantByPreference(details, pref) {
    if (!Array.isArray(details) || !details.length) return null;
    if (pref === "best") return details[0];
    if (pref === "lowest") return details[details.length - 1];
    const cap = Number(pref);
    if (cap > 0) {
      const fits = details.find((v) => {
        let side = v.width && v.height ? Math.min(v.width, v.height) : 0;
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
  async function resolveMediaInfo(id) {
    const token = (Number(id) / 1e15 * Math.PI).toString(36).replace(/(0+|\.)/g, "");
    const api = new URL("https://cdn.syndication.twimg.com/tweet-result");
    api.searchParams.set("id", id);
    api.searchParams.set("token", token);
    api.searchParams.set("lang", "zh-cn");
    for (const [name, value] of Object.entries(getSignature(id))) {
      api.searchParams.set(name, value);
    }
    const res = await gmRequest({
      method: "GET",
      url: api.toString(),
      responseType: "json",
      headers: { Origin: "https://platform.twitter.com", Accept: "application/json" }
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error("推文接口返回 " + res.status);
    }
    const data = res.response || {};
    const details = [];
    const seen = /* @__PURE__ */ new Set();
    const addVideoInfo = (info) => {
      const durationMs = Number(info && info.duration_millis) || 0;
      for (const v of info && info.variants || []) {
        if (!v || v.content_type !== "video/mp4" || !v.url || seen.has(v.url)) continue;
        seen.add(v.url);
        const { width, height } = resolutionFromVariant(v);
        details.push({
          url: v.url,
          bitrate: Number(v.bitrate) || 0,
          width,
          height,
          durationMs,
          quality: "",
          sizeBytes: estimateVariantSize(v, durationMs)
        });
      }
    };
    for (const m of data.mediaDetails || []) addVideoInfo(m && m.video_info);
    const bindings = data.card && data.card.binding_values;
    const unifiedRaw = bindings && bindings.unified_card && bindings.unified_card.string_value;
    if (typeof unifiedRaw === "string" && unifiedRaw) {
      try {
        const unified = JSON.parse(unifiedRaw);
        const entities = unified && unified.media_entities || {};
        for (const entity of Object.values(entities)) {
          if (entity && entity.video_info) addVideoInfo(entity.video_info);
        }
      } catch (e) {
      }
    }
    if (!details.length) throw new Error("这条推文没有视频/GIF");
    details.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
    for (const d of details) d.quality = qualityLabelForVariant(d);
    return {
      url: details[0].url,
      variants: details.map((d) => d.url),
      variantDetails: details
    };
  }
  async function resolveMediaURL(id) {
    return (await resolveMediaInfo(id)).url;
  }
  var RESOLVE_CACHE_TTL = 5 * 60 * 1e3;
  var RESOLVE_CACHE_MAX = 20;
  var resolveCache = /* @__PURE__ */ new Map();
  function pruneResolveCache() {
    const now = Date.now();
    for (const [k, rec] of Array.from(resolveCache)) {
      if (rec.done && now - rec.ts > RESOLVE_CACHE_TTL) resolveCache.delete(k);
    }
    while (resolveCache.size > RESOLVE_CACHE_MAX) {
      let victim = null;
      for (const [k, rec] of resolveCache) {
        if (rec.done) {
          victim = k;
          break;
        }
      }
      if (victim === null) victim = resolveCache.keys().next().value;
      if (victim === void 0) break;
      resolveCache.delete(victim);
    }
  }
  function storeResolvePromise(key, p) {
    const rec = { promise: p, info: null, done: false, ts: Date.now() };
    resolveCache.set(key, rec);
    p.then((info) => {
      rec.info = info;
      rec.done = true;
      rec.ts = Date.now();
      rec.promise = null;
      pruneResolveCache();
    }, () => {
      if (resolveCache.get(key) === rec) resolveCache.delete(key);
    });
    p.catch(() => {
    });
    pruneResolveCache();
    return p;
  }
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
  function resolveMediaFresh(id) {
    const key = String(id);
    return storeResolvePromise(key, resolveMediaInfo(key));
  }
  function clearResolveCache() {
    resolveCache.clear();
  }
  function resolveCacheSize() {
    return resolveCache.size;
  }
  function directVideoURL(video) {
    try {
      const isMp4 = (u) => typeof u === "string" && /^https?:\/\//i.test(u) && /\.mp4(?:[?#]|$)/i.test(u);
      if (isMp4(video.currentSrc)) return video.currentSrc;
      if (isMp4(video.src)) return video.src;
      const source = video.querySelector && video.querySelector("source[src]");
      if (source && isMp4(source.src)) return source.src;
      const poster = video.poster || "";
      const m = poster.match(/\/tweet_video_thumb\/([A-Za-z0-9_-]+)/);
      if (m) return "https://video.twimg.com/tweet_video/" + m[1] + ".mp4";
    } catch (e) {
    }
    return null;
  }

  // src/media/image-source.js
  function rawTweetImageURL(img) {
    try {
      if (!img || img.tagName !== "IMG") return null;
      for (const u of [img.currentSrc, img.src]) {
        if (typeof u === "string" && /^https?:\/\/pbs\.twimg\.com\/media\//i.test(u)) return u;
      }
    } catch (e) {
    }
    return null;
  }
  function isTweetImage(img) {
    return !!rawTweetImageURL(img);
  }
  function directImageURL(img) {
    const raw = rawTweetImageURL(img);
    if (!raw) return null;
    try {
      const u = new URL(raw, location.href);
      if (/(^|\.)pbs\.twimg\.com$/i.test(u.hostname) && /^\/media\//i.test(u.pathname)) {
        u.searchParams.set("name", "orig");
      }
      return u.href;
    } catch (e) {
      return raw;
    }
  }
  function mimeFromImageURL(url) {
    try {
      const u = new URL(url, location.href);
      const fmt = String(u.searchParams.get("format") || "").toLowerCase();
      if (fmt === "jpg" || fmt === "jpeg") return "image/jpeg";
      if (fmt === "png") return "image/png";
      if (fmt === "webp") return "image/webp";
      if (fmt === "gif") return "image/gif";
      const m = u.pathname.match(/\.(jpe?g|png|webp|gif)$/i);
      if (m) return m[1].toLowerCase() === "jpg" ? "image/jpeg" : "image/" + m[1].toLowerCase();
    } catch (e) {
    }
    return "image/jpeg";
  }
  function normalizeImageMime(contentType, url) {
    const clean = String(contentType || "").split(";")[0].trim().toLowerCase();
    if (clean === "image/jpg") return "image/jpeg";
    if (/^image\/(png|jpeg|webp|gif)$/.test(clean)) return clean;
    return mimeFromImageURL(url);
  }
  function extensionForImageMime(mime) {
    if (mime === "image/png") return "png";
    if (mime === "image/webp") return "webp";
    if (mime === "image/gif") return "gif";
    return "jpg";
  }

  // src/output/clipboard.js
  function bytesToBase64(bytes) {
    const CHUNK = 32768;
    let binary = "";
    for (let i = 0; i < bytes.length; i += CHUNK) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
    }
    return btoa(binary);
  }
  function mediaClipboardHtml(bytes, mime, filename) {
    const alt = String(filename || "twgif.gif").replace(/[&"<>]/g, "");
    return '<img src="data:' + (mime || "image/gif") + ";base64," + bytesToBase64(bytes) + '" alt="' + alt + '">';
  }
  function gifClipboardHtml(gif, filename) {
    return mediaClipboardHtml(gif, "image/gif", filename || "twgif.gif");
  }
  function canvasToPngBlob(canvas) {
    return new Promise((resolve, reject) => {
      try {
        canvas.toBlob((blob) => {
          if (blob) resolve(blob);
          else reject(new Error("图片转码失败"));
        }, "image/png");
      } catch (err) {
        reject(err);
      }
    });
  }
  function drawToPngBlob(source, width, height) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, width);
    canvas.height = Math.max(1, height);
    const ctx = canvas.getContext("2d");
    if (!ctx) return Promise.reject(new Error("图片转码失败"));
    ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
    return canvasToPngBlob(canvas);
  }
  async function imageBufferToPngBlob(buffer, mime) {
    const srcBlob = new Blob([buffer], { type: mime || "image/jpeg" });
    if (mime === "image/png") return srcBlob;
    if (typeof createImageBitmap === "function") {
      let bitmap = null;
      try {
        bitmap = await createImageBitmap(srcBlob);
        const blob = await drawToPngBlob(bitmap, bitmap.width, bitmap.height);
        if (blob) return blob;
      } catch (err) {
      } finally {
        if (bitmap && typeof bitmap.close === "function") bitmap.close();
      }
    }
    const url = URL.createObjectURL(srcBlob);
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("图片解码失败"));
        el.src = url;
      });
      return await drawToPngBlob(img, img.naturalWidth || img.width, img.naturalHeight || img.height);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  async function copyImageToClipboard(buffer, mime, filename) {
    const name = String(filename || "twgif.png");
    const CI = typeof ClipboardItem !== "undefined" ? ClipboardItem : typeof window !== "undefined" ? window.ClipboardItem : void 0;
    let pngBlob = null;
    try {
      pngBlob = await imageBufferToPngBlob(buffer, mime);
    } catch (err) {
      console.warn("[twgif] 图片转 PNG 失败，回退 HTML 剪贴板", err);
    }
    if (pngBlob && typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.write === "function" && typeof CI === "function") {
      try {
        await navigator.clipboard.write([new CI({
          "image/png": pngBlob,
          "text/plain": new Blob([name], { type: "text/plain" })
        })]);
        return { ok: true, formats: ["png", "text"] };
      } catch (err) {
        console.warn("[twgif] image/png 剪贴板写入失败，回退 HTML data URL", err);
      }
    }
    const html = mediaClipboardHtml(new Uint8Array(buffer), mime || "image/jpeg", name);
    if (typeof GM_setClipboard === "function") {
      try {
        GM_setClipboard(html, "html");
        return { ok: true, formats: ["html"] };
      } catch (err) {
        console.warn("[twgif] GM_setClipboard 写入失败", err);
      }
    } else {
      console.warn("[twgif] GM_setClipboard 不可用，跳过图片剪贴板复制");
    }
    return { ok: false, formats: [] };
  }
  async function copyGifToClipboard(gif, filename) {
    const name = String(filename || "twgif.gif");
    const html = gifClipboardHtml(gif, name);
    const CI = typeof ClipboardItem !== "undefined" ? ClipboardItem : typeof window !== "undefined" ? window.ClipboardItem : void 0;
    if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.write === "function" && typeof CI === "function") {
      try {
        await navigator.clipboard.write([new CI({
          "text/html": new Blob([html], { type: "text/html" }),
          "text/plain": new Blob([name], { type: "text/plain" })
        })]);
        return { ok: true, formats: ["html", "text"] };
      } catch (err) {
        console.warn("[twgif] 双格式剪贴板写入失败，回退 GM_setClipboard", err);
      }
    }
    if (typeof GM_setClipboard === "function") {
      try {
        GM_setClipboard(html, "html");
        return { ok: true, formats: ["html"] };
      } catch (err) {
        console.warn("[twgif] GM_setClipboard 写入失败", err);
      }
    } else {
      console.warn("[twgif] GM_setClipboard 不可用，跳过剪贴板复制");
    }
    return { ok: false, formats: [] };
  }

  // src/core/async.js
  var sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  function waitEvent(el, name, timeout, errName) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(name + " 超时"));
      }, timeout || 15e3);
      function on() {
        cleanup();
        resolve();
      }
      function onErr() {
        cleanup();
        reject(new Error(errName || "媒体元素报错"));
      }
      function cleanup() {
        el.removeEventListener(name, on);
        if (errName) el.removeEventListener("error", onErr);
        clearTimeout(timer);
      }
      el.addEventListener(name, on);
      if (errName) el.addEventListener("error", onErr);
    });
  }
  function seekTo(video, t) {
    const target = Math.max(0, Math.min(t, video.duration - 1e-3));
    if (Math.abs(video.currentTime - target) < 5e-4) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error("跳帧超时"));
      }, 5e3);
      function on() {
        cleanup();
        resolve();
      }
      function cleanup() {
        video.removeEventListener("seeked", on);
        clearTimeout(timer);
      }
      video.addEventListener("seeked", on);
      try {
        video.currentTime = target;
      } catch (e) {
        cleanup();
        reject(e);
      }
    });
  }
  function yieldToUI() {
    if (typeof scheduler !== "undefined" && scheduler && typeof scheduler.yield === "function") {
      return scheduler.yield();
    }
    return new Promise((resolve) => {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => {
        ch.port1.close();
        resolve();
      };
      ch.port2.postMessage(0);
    });
  }

  // src/net/download-cache.js
  var DOWNLOAD_CACHE_TTL = 60 * 1e3;
  var DOWNLOAD_CACHE_MAX_ENTRIES = 3;
  var DOWNLOAD_CACHE_MAX_BYTES = 32 * 1024 * 1024;
  var DOWNLOAD_RETRY_DELAY_MS = 350;
  var downloadEntries = /* @__PURE__ */ new Map();
  function sizeLimitError() {
    const err = new Error("GIF 转码视频超过 " + getCfg().maxMB + "MB 限制");
    err.code = "SIZE_LIMIT";
    return err;
  }
  function makeVideoDownloadError(status) {
    const err = new Error("视频下载失败 " + status);
    err.status = status;
    return err;
  }
  function isRetryableDownloadError(err) {
    const st = err && err.status || 0;
    return st === 403 || st === 429 || st >= 500;
  }
  function isSizeLimitError(err) {
    return !!(err && (err.code === "SIZE_LIMIT" || /^(?:GIF 转码)?视频超过 /.test(String(err.message || ""))));
  }
  function limitBytesFor(entry) {
    return entry && entry.ignoreSizeLimit ? Infinity : getCfg().maxMB * 1024 * 1024;
  }
  function exceedsSizeLimit(loaded, total, entry) {
    const maxBytes = limitBytesFor(entry);
    return total > 0 && total > maxBytes || loaded > maxBytes;
  }
  function gmDownloadAttempt(url, headers, onProgress, setAbort, entry) {
    let req = null;
    const opts = {
      method: "GET",
      url,
      responseType: "arraybuffer",
      onprogress: (e) => {
        if (!e || entry && entry.aborted) return;
        const loaded = Number(e.loaded) || 0;
        const total = Number(e.total) || 0;
        if (exceedsSizeLimit(loaded, total, entry)) {
          if (req) req.abort(sizeLimitError());
          return;
        }
        onProgress(loaded, total);
      }
    };
    if (headers) opts.headers = headers;
    req = rawGmRequest(opts);
    setAbort((reason) => req.abort(reason));
    return req.promise.then((res) => {
      if (!res || res.status < 200 || res.status >= 300) {
        throw makeVideoDownloadError(res ? res.status : 0);
      }
      const buf = res.response;
      if (!buf) throw new Error("视频响应为空");
      const byteLength = buf.byteLength || 0;
      if (byteLength > limitBytesFor(entry)) throw sizeLimitError();
      return buf;
    });
  }
  function canUsePageFetch() {
    try {
      if (window.__twgifDisablePageFetch) return false;
      if (typeof window.__twgifPageFetch === "function") return true;
      if (typeof location === "undefined") return false;
      return /(^|\.)(x|twitter)\.com$/i.test(location.hostname || "");
    } catch (e) {
      return false;
    }
  }
  async function pageFetchAttempt(url, onProgress, setAbort, entry) {
    const fetchFn = typeof window.__twgifPageFetch === "function" ? window.__twgifPageFetch : typeof unsafeWindow !== "undefined" && unsafeWindow.fetch ? unsafeWindow.fetch.bind(unsafeWindow) : window.fetch.bind(window);
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    setAbort(() => {
      try {
        if (controller) controller.abort();
      } catch (e) {
      }
    });
    let res;
    try {
      res = await fetchFn(url, {
        credentials: "omit",
        signal: controller ? controller.signal : void 0
      });
    } catch (err) {
      throw new Error("页面下载失败");
    }
    if (!res || !res.ok) throw makeVideoDownloadError(res ? res.status : 0);
    const lenHeader = res.headers && res.headers.get ? res.headers.get("content-length") : null;
    const total = lenHeader ? Number(lenHeader) : 0;
    if (exceedsSizeLimit(0, total, entry)) throw sizeLimitError();
    if (res.body && typeof res.body.getReader === "function") {
      const reader = res.body.getReader();
      const chunks = [];
      let loaded = 0;
      for (; ; ) {
        let part;
        try {
          part = await reader.read();
        } catch (err) {
          throw new Error("页面下载失败");
        }
        if (part.done) break;
        const value = part.value;
        if (!value) continue;
        loaded += value.byteLength;
        if (exceedsSizeLimit(loaded, total, entry)) {
          try {
            await reader.cancel();
          } catch (e) {
          }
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
      if (loaded > limitBytesFor(entry)) throw sizeLimitError();
      return out.buffer;
    }
    let buf;
    try {
      buf = await res.arrayBuffer();
    } catch (err) {
      throw new Error("页面下载失败");
    }
    if (buf.byteLength > limitBytesFor(entry)) throw sizeLimitError();
    onProgress(buf.byteLength, buf.byteLength);
    return buf;
  }
  function responseHeaderValue(res, name) {
    const raw = res && (res.responseHeaders || res.headers);
    if (typeof raw !== "string") return "";
    const lower = name.toLowerCase();
    for (const line of raw.split(/\r?\n/)) {
      const idx = line.indexOf(":");
      if (idx < 0) continue;
      if (line.slice(0, idx).trim().toLowerCase() === lower) return line.slice(idx + 1).trim();
    }
    return "";
  }
  async function pageFetchImage(url, onProgress) {
    const fetchFn = typeof window.__twgifPageFetch === "function" ? window.__twgifPageFetch : typeof unsafeWindow !== "undefined" && unsafeWindow.fetch ? unsafeWindow.fetch.bind(unsafeWindow) : window.fetch.bind(window);
    let res;
    try {
      res = await fetchFn(url, { credentials: "omit" });
    } catch (err) {
      throw new Error("页面图片下载失败");
    }
    if (!res || !res.ok) {
      const err = new Error("图片下载失败 " + (res ? res.status : 0));
      err.status = res ? res.status : 0;
      throw err;
    }
    const mime = normalizeImageMime(res.headers && res.headers.get ? res.headers.get("content-type") : "", url);
    const lenHeader = res.headers && res.headers.get ? res.headers.get("content-length") : null;
    const total = lenHeader ? Number(lenHeader) || 0 : 0;
    let buffer;
    if (res.body && typeof res.body.getReader === "function") {
      const reader = res.body.getReader();
      const chunks = [];
      let loaded = 0;
      for (; ; ) {
        let part;
        try {
          part = await reader.read();
        } catch (err) {
          throw new Error("页面图片下载失败");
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
        throw new Error("页面图片下载失败");
      }
      onProgress(buffer.byteLength, buffer.byteLength);
    }
    return { buffer, mime };
  }
  async function gmFetchImage(url, onProgress) {
    const req = rawGmRequest({
      method: "GET",
      url,
      responseType: "arraybuffer",
      headers: { Referer: "https://x.com/" },
      onprogress: (e) => {
        if (!e) return;
        onProgress(Number(e.loaded) || 0, Number(e.total) || 0);
      }
    });
    const res = await req.promise;
    if (!res || res.status < 200 || res.status >= 300) {
      const err = new Error("图片下载失败 " + (res ? res.status : 0));
      err.status = res ? res.status : 0;
      throw err;
    }
    const buffer = res.response;
    if (!buffer) throw new Error("图片响应为空");
    const mime = normalizeImageMime(responseHeaderValue(res, "content-type"), url);
    onProgress(buffer.byteLength || 0, buffer.byteLength || 0);
    return { buffer, mime };
  }
  async function downloadImage(url, onProgress) {
    if (canUsePageFetch() && /^https?:\/\/pbs\.twimg\.com\//i.test(url)) {
      try {
        return await pageFetchImage(url, onProgress);
      } catch (err) {
      }
    }
    return gmFetchImage(url, onProgress);
  }
  function evictDownloadEntry(entry) {
    if (!entry) return;
    if (entry.status === "running") return;
    if (downloadEntries.get(entry.url) === entry) downloadEntries.delete(entry.url);
    if (entry.cleanupTimer) {
      clearTimeout(entry.cleanupTimer);
      entry.cleanupTimer = null;
    }
    entry.bytes = null;
    entry.listeners.clear();
  }
  function pruneDownloadCache(keepUrl) {
    const now = Date.now();
    for (const e of Array.from(downloadEntries.values())) {
      if (e.status === "done" && now - e.ts > DOWNLOAD_CACHE_TTL) evictDownloadEntry(e);
    }
    const evictable = Array.from(downloadEntries.values()).filter((e) => e.status === "done" && e.url !== keepUrl).sort((a, b) => a.ts - b.ts);
    let totalBytes = 0;
    for (const e of downloadEntries.values()) {
      if (e.status === "done") totalBytes += e.bytes ? e.bytes.byteLength : 0;
    }
    while (evictable.length && (downloadEntries.size > DOWNLOAD_CACHE_MAX_ENTRIES || totalBytes > DOWNLOAD_CACHE_MAX_BYTES)) {
      const e = evictable.shift();
      totalBytes -= e.bytes ? e.bytes.byteLength : 0;
      evictDownloadEntry(e);
    }
  }
  function abortDownloadEntry(entry, reason) {
    if (!entry || entry.status !== "running" || entry.aborted) return;
    entry.aborted = true;
    if (downloadEntries.get(entry.url) === entry) downloadEntries.delete(entry.url);
    try {
      if (entry.abortCurrent) entry.abortCurrent(reason || new Error("已取消"));
    } catch (e) {
    }
  }
  function abortRunningDownload(url) {
    const entry = downloadEntries.get(url);
    if (entry && entry.status === "running") abortDownloadEntry(entry);
  }
  function runDownloadEntry(entry) {
    const notify = () => {
      const total = entry.total || 0;
      for (const fn of Array.from(entry.listeners)) {
        try {
          fn(entry.loaded, total);
        } catch (e) {
        }
      }
    };
    const onProgress = (loaded, total) => {
      if (entry.status !== "running" || entry.aborted) return;
      entry.loaded = loaded || 0;
      entry.total = total || 0;
      notify();
    };
    const setAbort = (fn) => {
      entry.abortCurrent = fn;
    };
    (async () => {
      try {
        let buf = null;
        let firstErr = null;
        let pageErr = null;
        const pageFetchable = canUsePageFetch() && /^https:\/\/video(?:-s)?\.twimg\.com\//i.test(entry.url || "");
        if (pageFetchable) {
          try {
            buf = await pageFetchAttempt(entry.url, onProgress, setAbort, entry);
          } catch (err) {
            if (entry.aborted) throw new Error("已取消");
            if (isSizeLimitError(err)) throw err;
            pageErr = err;
          }
        }
        if (!buf) {
          try {
            buf = await gmDownloadAttempt(entry.url, null, onProgress, setAbort, entry);
          } catch (err) {
            if (entry.aborted) throw new Error("已取消");
            if (isSizeLimitError(err)) throw err;
            if (!isRetryableDownloadError(err)) throw err;
            firstErr = err;
          }
        }
        if (!buf && firstErr) {
          await sleep(DOWNLOAD_RETRY_DELAY_MS);
          if (entry.aborted) throw new Error("已取消");
          try {
            buf = await gmDownloadAttempt(entry.url, { Referer: "https://x.com/" }, onProgress, setAbort, entry);
          } catch (err) {
            if (entry.aborted) throw new Error("已取消");
            if (isSizeLimitError(err)) throw err;
            if (err && err.status && !isRetryableDownloadError(err)) throw err;
            throw err && err.status ? err : firstErr;
          }
        }
        if (!buf) throw firstErr || pageErr || new Error("视频响应为空");
        if (entry.aborted) throw new Error("已取消");
        const size = buf.byteLength || 0;
        if (size > limitBytesFor(entry)) throw sizeLimitError();
        entry.status = "done";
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
        entry.status = "failed";
        entry.error = err;
        entry.ts = Date.now();
        entry.abortCurrent = null;
        if (downloadEntries.get(entry.url) === entry) downloadEntries.delete(entry.url);
        entry._reject(err);
      }
    })();
  }
  function startDownloadEntry(url, opts) {
    pruneDownloadCache();
    const ignoreSizeLimit = !!(opts && opts.ignoreSizeLimit);
    const existing = downloadEntries.get(url);
    if (existing && (existing.status === "running" || existing.status === "done")) {
      if (existing.status === "done" || !!existing.ignoreSizeLimit === ignoreSizeLimit) {
        return existing;
      }
      abortDownloadEntry(existing);
    }
    if (existing && existing.status !== "running") evictDownloadEntry(existing);
    const entry = {
      url,
      status: "running",
      loaded: 0,
      total: 0,
      bytes: null,
      listeners: /* @__PURE__ */ new Set(),
      pinned: !!(opts && opts.pinned),
      ignoreSizeLimit,
      abortCurrent: null,
      aborted: false,
      error: null,
      ts: Date.now(),
      cleanupTimer: null
    };
    entry.promise = new Promise((resolve, reject) => {
      entry._resolve = resolve;
      entry._reject = reject;
    });
    entry.promise.catch(() => {
    });
    downloadEntries.set(url, entry);
    runDownloadEntry(entry);
    return entry;
  }
  function subscribeDownload(entry, fn) {
    entry.listeners.add(fn);
    if (entry.loaded > 0 || entry.total > 0) {
      try {
        fn(entry.loaded, entry.total || 0);
      } catch (e) {
      }
    }
    return () => entry.listeners.delete(fn);
  }
  function clearDownloadCache() {
    for (const e of Array.from(downloadEntries.values())) {
      if (e.cleanupTimer) {
        clearTimeout(e.cleanupTimer);
        e.cleanupTimer = null;
      }
      if (e.status === "running") abortDownloadEntry(e);
      else evictDownloadEntry(e);
    }
    downloadEntries.clear();
  }
  function downloadEntryState(url) {
    const e = downloadEntries.get(url);
    return e ? { status: e.status, loaded: e.loaded, total: e.total, pinned: e.pinned } : null;
  }
  function downloadCacheSize() {
    return downloadEntries.size;
  }

  // src/net/prefetch.js
  var HOVER_PREFETCH_CANCEL_MS = 15e3;
  var ctxPrefetch = /* @__PURE__ */ new WeakMap();
  var hoverPrefetchSessions = /* @__PURE__ */ new Set();
  function ctxLiveVideoURL(ctx) {
    if (!ctx) return null;
    return ctx.video && ctx.video.isConnected && directVideoURL(ctx.video) || ctx.videoURL || null;
  }
  function ctxLiveImageURL(ctx) {
    if (!ctx) return null;
    return ctx.image && ctx.image.isConnected && directImageURL(ctx.image) || ctx.imageURL || null;
  }
  function cleanupHoverSession(session) {
    if (!session) return;
    hoverPrefetchSessions.delete(session);
    if (session.timer) {
      clearTimeout(session.timer);
      session.timer = null;
    }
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
        if (session.entry && session.entry.status === "running") abortDownloadEntry(session.entry);
      }, HOVER_PREFETCH_CANCEL_MS);
    }
    entry.promise.then(() => cleanupHoverSession(session), () => cleanupHoverSession(session));
  }
  function prefetchResolveForCtx(ctx) {
    if (!ctx || !ctx.id || ctx.kind === "image") return;
    if (ctxLiveVideoURL(ctx)) return;
    const cand = Array.isArray(ctx.candidates) && ctx.candidates[0] || { id: ctx.id, author: ctx.author };
    if (!cand || !cand.id) return;
    resolveMediaCached(cand.id).catch(() => {
    });
  }
  function prefetchForCtx(ctx) {
    if (!ctx || !ctx.id || ctx.kind === "image") return;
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
        if (!session.pinned && session.entry.status === "running") trackHoverSession(session, session.entry);
      }
      return;
    }
    const cand = Array.isArray(ctx.candidates) && ctx.candidates[0] || { id: ctx.id, author: ctx.author };
    if (!cand || !cand.id) return;
    resolveMediaCached(cand.id).then((info) => {
      if (session.aborted || session.entry) return;
      session.entry = startDownloadEntry(info.url, { pinned: session.pinned });
      if (!session.pinned && session.entry.status === "running") trackHoverSession(session, session.entry);
    }).catch(() => {
    });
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
      if (session.pinned) {
        cleanupHoverSession(session);
        continue;
      }
      session.aborted = true;
      cleanupHoverSession(session);
      if (session.entry && session.entry.status === "running") abortDownloadEntry(session.entry);
    }
  }

  // src/core/gif-encoder.js
  function quantize(samples, maxColors) {
    if (!samples.length) return [[0, 0, 0]];
    const boxRanges = (box) => {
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
          if (range[c] > bestRange) {
            bestRange = range[c];
            bestIdx = i;
            bestCh = c;
          }
        }
      }
      if (bestIdx < 0 || bestRange <= 0) break;
      const items = boxes[bestIdx].items;
      items.sort((a, b) => a[bestCh] - b[bestCh]);
      const mid = items.length >> 1;
      const left = items.slice(0, mid);
      const right = items.slice(mid);
      boxes.splice(
        bestIdx,
        1,
        { items: left, ranges: boxRanges(left) },
        { items: right, ranges: boxRanges(right) }
      );
    }
    return boxes.filter((b) => b.items.length).map(({ items: box }) => {
      let r = 0, g = 0, b = 0;
      for (const p of box) {
        r += p[0];
        g += p[1];
        b += p[2];
      }
      return [Math.round(r / box.length), Math.round(g / box.length), Math.round(b / box.length)];
    }).slice(0, maxColors);
  }
  function makeMapper(palette) {
    const cache = new Int16Array(32768).fill(-1);
    const len = palette.length;
    function remap(r, g, b) {
      let best = 0, bestD = Infinity;
      for (let i = 0; i < len; i++) {
        const p = palette[i];
        const dr = r - p[0], dg = g - p[1], db = b - p[2];
        const d = dr * dr * 0.299 + dg * dg * 0.587 + db * db * 0.114;
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
      return best;
    }
    function map(r, g, b) {
      const key = r >> 3 << 10 | g >> 3 << 5 | b >> 3;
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
  var LZW_HASH_SIZE = 16384;
  var LZW_HASH_MASK = LZW_HASH_SIZE - 1;
  var lzwKeys = new Int32Array(LZW_HASH_SIZE);
  var lzwVals = new Int32Array(LZW_HASH_SIZE);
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
        out[pos++] = acc & 255;
        acc >>>= 8;
        accBits -= 8;
      }
    }
    emit(clear);
    let prefix = indices[0];
    for (let i = 1; i < indices.length; i++) {
      const k = indices[i];
      const key = prefix << 8 | k;
      let h = (key ^ key >> 10) & LZW_HASH_MASK;
      for (; ; ) {
        const tk = lzwKeys[h];
        if (tk === key) {
          prefix = lzwVals[h];
          break;
        }
        if (tk === -1) {
          emit(prefix);
          if (next === 4096) {
            emit(clear);
            lzwKeys.fill(-1);
            next = eoi + 1;
            codeSize = minCodeSize + 1;
          } else {
            if (next >= 1 << codeSize) codeSize++;
            lzwKeys[h] = key;
            lzwVals[h] = next++;
          }
          prefix = k;
          break;
        }
        h = h + 1 & LZW_HASH_MASK;
      }
    }
    emit(prefix);
    emit(eoi);
    if (accBits > 0) out[pos++] = acc & 255;
    return out.subarray(0, pos);
  }
  var GifWriter = class {
    constructor(width, height, palette) {
      this.width = width;
      this.height = height;
      this.palette = palette;
      let bits = 2;
      while (1 << bits < palette.length) bits++;
      this.bits = bits;
      this._header = this.makeHeader();
      this.parts = [this._header];
    }
    makeHeader() {
      const pal = this.palette;
      const bits = this.bits;
      const size = 1 << bits;
      const buf = [];
      const str = (s) => {
        for (let i = 0; i < s.length; i++) buf.push(s.charCodeAt(i));
      };
      str("GIF89a");
      buf.push(this.width & 255, this.width >> 8 & 255);
      buf.push(this.height & 255, this.height >> 8 & 255);
      buf.push(128 | 112 | bits - 1);
      buf.push(0, 0);
      for (let i = 0; i < size; i++) {
        const c = pal[i] || [0, 0, 0];
        buf.push(c[0], c[1], c[2]);
      }
      buf.push(33, 255, 11);
      str("NETSCAPE2.0");
      buf.push(3, 1, 0, 0, 0);
      return new Uint8Array(buf);
    }
    addFrame(indices, delayCs) {
      const bits = this.bits;
      const data = lzwEncode(indices, bits);
      const blocks = Math.ceil(data.length / 255);
      const out = new Uint8Array(19 + data.length + blocks + 1);
      let o = 0;
      out[o++] = 33;
      out[o++] = 249;
      out[o++] = 4;
      out[o++] = 4;
      out[o++] = delayCs & 255;
      out[o++] = delayCs >> 8 & 255;
      out[o++] = 0;
      out[o++] = 0;
      out[o++] = 44;
      out[o++] = 0;
      out[o++] = 0;
      out[o++] = 0;
      out[o++] = 0;
      out[o++] = this.width & 255;
      out[o++] = this.width >> 8 & 255;
      out[o++] = this.height & 255;
      out[o++] = this.height >> 8 & 255;
      out[o++] = 0;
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
      this.parts.push(new Uint8Array([59]));
      let total = 0;
      for (const p of this.parts) total += p.length;
      const out = new Uint8Array(total);
      let off = 0;
      for (const p of this.parts) {
        out.set(p, off);
        off += p.length;
      }
      return out;
    }
  };

  // src/media/video-frames.js
  async function videoToGif(objectURL, onProgress, options) {
    const cooperative = !!(options && options.cooperative);
    const cfg2 = getCfg();
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.style.cssText = "position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;pointer-events:none;";
    video.src = objectURL;
    document.body.appendChild(video);
    try {
      await waitEvent(video, "loadeddata", 2e4, "视频解码失败");
      if (!isFinite(video.duration) || video.duration <= 0) throw new Error("读不到视频时长");
      const duration = Math.min(video.duration, cfg2.maxSeconds);
      const fps = Math.max(2, Math.min(30, cfg2.fps));
      const totalFrames = Math.max(1, Math.floor(duration * fps));
      let w = Math.max(80, Math.min(1080, cfg2.width));
      w = Math.round(w / 2) * 2;
      const h = Math.max(2, Math.round(video.videoHeight * w / video.videoWidth));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      const startSeek = (t) => {
        const p = seekTo(video, t);
        p.catch(() => {
        });
        return p;
      };
      let samples = [];
      const sampleCount = Math.min(totalFrames, 6);
      const sampleTime = (i) => (i + 0.5) * duration / sampleCount;
      let pendingSeek = startSeek(sampleTime(0));
      for (let i = 0; i < sampleCount; i++) {
        await pendingSeek;
        ctx.drawImage(video, 0, 0, w, h);
        const px = ctx.getImageData(0, 0, w, h).data;
        pendingSeek = startSeek(i + 1 < sampleCount ? sampleTime(i + 1) : 0);
        for (let p = 0; p < px.length; p += 128) {
          samples.push([px[p], px[p + 1], px[p + 2]]);
        }
        onProgress("palette", i + 1, sampleCount);
      }
      if (samples.length > 15e3) {
        const step = samples.length / 15e3;
        const out = [];
        for (let i = 0; i < 15e3; i++) out.push(samples[Math.floor(i * step)]);
        samples = out;
      }
      const palette = quantize(samples, 256);
      if (cooperative) await yieldToUI();
      const map = makeMapper(palette);
      const mapCache = map.cache;
      const mapRemap = map.remap;
      const writer = new GifWriter(w, h, palette);
      const delay = Math.max(2, Math.round(100 / fps));
      const frameSize = w * h;
      for (let i = 0; i < totalFrames; i++) {
        await pendingSeek;
        ctx.drawImage(video, 0, 0, w, h);
        const px = ctx.getImageData(0, 0, w, h).data;
        pendingSeek = i + 1 < totalFrames ? startSeek((i + 1) / fps) : null;
        const indices = new Uint8Array(frameSize);
        for (let p = 0, q = 0; q < frameSize; p += 4, q++) {
          const r = px[p], g = px[p + 1], b = px[p + 2];
          const key = r >> 3 << 10 | g >> 3 << 5 | b >> 3;
          let idx = mapCache[key];
          if (idx < 0) {
            idx = mapRemap(r, g, b);
            mapCache[key] = idx;
          }
          indices[q] = idx;
        }
        writer.addFrame(indices, delay);
        onProgress("encode", i + 1, totalFrames);
        if (cooperative) await yieldToUI();
      }
      return writer.finish();
    } finally {
      video.removeAttribute("src");
      video.load();
      video.remove();
    }
  }

  // src/media/tweet-target.js
  function cleanAuthor(name) {
    return String(name || "").replace(/[^\w]/g, "") || "x";
  }
  function parseStatusLink(link) {
    const href = link && (link.getAttribute ? link.getAttribute("href") : link);
    const m = String(href || "").match(/\/([^/?#]+)\/status(?:es)?\/(\d+)(?:[/?#]|$)/);
    if (!m) return null;
    return { id: m[2], author: cleanAuthor(m[1]) };
  }
  function pageTweetTarget() {
    const pathname = typeof location !== "undefined" && location.pathname || "";
    const m = pathname.match(/^\/([^/]+)\/status(?:es)?\/(\d+)/);
    if (m) return { id: m[2], author: cleanAuthor(m[1]) };
    const m2 = pathname.match(/\/status(?:es)?\/(\d+)/);
    return m2 ? { id: m2[1], author: "x" } : null;
  }
  function collectTweetTargets(mediaEl) {
    const out = [];
    const seen = /* @__PURE__ */ new Set();
    const add = (t) => {
      if (t && t.id && !seen.has(t.id)) {
        seen.add(t.id);
        out.push({ id: t.id, author: t.author || "x" });
      }
    };
    try {
      if (mediaEl.closest) add(parseStatusLink(mediaEl.closest('a[href*="/status/"]')));
    } catch (e) {
    }
    let el = mediaEl.parentElement;
    for (let depth = 0; el && el !== document.body && el !== document.documentElement && depth < 40; depth++, el = el.parentElement) {
      if (!el.querySelectorAll) continue;
      const links = el.querySelectorAll('a[href*="/status/"]');
      for (let i = 0; i < links.length; i++) add(parseStatusLink(links[i]));
    }
    add(pageTweetTarget());
    return out;
  }

  // src/ui/theme.js
  var menuTheme = null;
  function getMenuTheme() {
    return menuTheme;
  }
  function setMenuTheme(theme) {
    menuTheme = theme;
  }
  function isDarkColor(color) {
    const m = String(color || "").match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?/i);
    if (!m) return false;
    const alpha = m[4] === void 0 ? 1 : parseFloat(m[4]);
    if (alpha < 0.5) return false;
    return 0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3]) < 128;
  }
  function hasPaint(bg) {
    if (!bg || bg === "transparent") return false;
    const m = String(bg).match(/^rgba?\(([^)]+)\)$/i);
    if (!m) return true;
    const parts = m[1].split(/[,\s/]+/).filter(Boolean);
    return parts.length < 4 || parseFloat(parts[3]) > 0;
  }

  // src/ui/toast.js
  var toastStackEl = null;
  var noticeCard = null;
  function ensureToastStack() {
    if (toastStackEl && toastStackEl.isConnected) return toastStackEl;
    toastStackEl = document.createElement("div");
    toastStackEl.id = "twgif-toasts";
    toastStackEl.setAttribute("data-twgif-toasts", "1");
    toastStackEl.style.cssText = [
      "position:fixed;left:50%;bottom:48px;transform:translateX(-50%);",
      "z-index:2147483647;display:flex;flex-direction:column;gap:8px;",
      "align-items:center;pointer-events:none;"
    ].join("");
    document.body.appendChild(toastStackEl);
    return toastStackEl;
  }
  function applyCardTheme(card) {
    const menuTheme2 = getMenuTheme();
    const bg = menuTheme2 && menuTheme2.bg && menuTheme2.bg !== "rgba(0, 0, 0, 0)" ? menuTheme2.bg : "#ffffff";
    const fg = menuTheme2 && menuTheme2.fg ? menuTheme2.fg : "#0f1419";
    const bd = menuTheme2 && menuTheme2.border ? menuTheme2.border : "rgba(0,0,0,0.15)";
    card.el.style.background = bg;
    card.el.style.color = fg;
    card.el.style.border = "1px solid " + bd;
    card.trackEl.style.background = isDarkColor(bg) ? "rgba(255,255,255,0.18)" : "rgba(15,20,25,0.10)";
  }
  function createToastCard(opts) {
    const o = opts || {};
    const el = document.createElement("div");
    if (o.id) el.id = o.id;
    el.setAttribute("data-twgif-toast", "1");
    el.setAttribute("data-mode", "hidden");
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    if (o.job) {
      el.setAttribute("data-twgif-job", String(o.job));
      el.setAttribute("data-state", "queued");
    }
    el.style.cssText = [
      "box-sizing:border-box;min-width:240px;max-width:min(360px,80vw);",
      "padding:10px 14px 12px;border-radius:16px;",
      "box-shadow:0 4px 14px rgba(0,0,0,.18);",
      "pointer-events:none;opacity:1;transition:opacity .22s ease;",
      'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;',
      "font-size:13px;font-weight:500;line-height:17px;"
    ].join("");
    const row = document.createElement("div");
    row.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:12px;min-width:0;";
    const labelEl = document.createElement("span");
    labelEl.style.cssText = "flex:1 1 auto;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;";
    const pctEl = document.createElement("span");
    pctEl.style.cssText = "flex:0 0 auto;display:none;opacity:.65;font-variant-numeric:tabular-nums;";
    row.appendChild(labelEl);
    row.appendChild(pctEl);
    const trackEl = document.createElement("div");
    trackEl.setAttribute("role", "progressbar");
    trackEl.setAttribute("aria-valuemin", "0");
    trackEl.setAttribute("aria-valuemax", "100");
    trackEl.style.cssText = [
      "position:relative;display:none;height:4px;margin-top:8px;",
      "border-radius:9999px;overflow:hidden;"
    ].join("");
    const fillEl = document.createElement("div");
    fillEl.style.cssText = [
      "height:100%;width:0%;border-radius:9999px;background:#1d9bf0;",
      "will-change:transform;"
    ].join("");
    trackEl.appendChild(fillEl);
    el.appendChild(row);
    el.appendChild(trackEl);
    const card = { el, labelEl, pctEl, trackEl, fillEl, anim: null, timer: null };
    card.stopAnim = () => {
      if (!card.anim) return;
      try {
        card.anim.cancel();
      } catch (e) {
      }
      card.anim = null;
    };
    card.set = (text, progress) => {
      applyCardTheme(card);
      card.labelEl.textContent = text;
      if (typeof progress === "number" && isFinite(progress)) {
        const pct = Math.max(0, Math.min(100, Math.round(progress)));
        el.dataset.mode = "determinate";
        trackEl.style.display = "block";
        trackEl.setAttribute("aria-valuenow", String(pct));
        card.stopAnim();
        fillEl.style.transform = "none";
        fillEl.style.width = pct + "%";
        pctEl.textContent = pct + "%";
        pctEl.style.display = "";
      } else if (progress === "indeterminate") {
        el.dataset.mode = "indeterminate";
        trackEl.style.display = "block";
        trackEl.removeAttribute("aria-valuenow");
        pctEl.style.display = "none";
        pctEl.textContent = "";
        fillEl.style.width = "35%";
        if (!card.anim && typeof fillEl.animate === "function") {
          card.anim = fillEl.animate(
            [{ transform: "translateX(-100%)" }, { transform: "translateX(290%)" }],
            { duration: 1100, iterations: Infinity, easing: "ease-in-out" }
          );
        }
      } else {
        el.dataset.mode = "hidden";
        trackEl.style.display = "none";
        trackEl.removeAttribute("aria-valuenow");
        pctEl.style.display = "none";
        pctEl.textContent = "";
        card.stopAnim();
        fillEl.style.transform = "none";
        fillEl.style.width = "0%";
      }
      el.style.display = "block";
      el.style.opacity = "1";
      clearTimeout(card.timer);
      card.timer = null;
    };
    card.hideAfter = (ms, remove) => {
      clearTimeout(card.timer);
      card.timer = setTimeout(() => {
        el.style.opacity = "0";
        card.timer = setTimeout(() => {
          el.style.display = "none";
          if (remove) el.remove();
        }, 220);
      }, ms);
    };
    ensureToastStack().appendChild(el);
    return card;
  }
  function ensureNoticeCard() {
    if (noticeCard && noticeCard.el.isConnected) return noticeCard;
    noticeCard = createToastCard({ id: "twgif-toast" });
    return noticeCard;
  }
  function toast(text, hideAfterMs, progress) {
    const card = ensureNoticeCard();
    card.set(text, progress);
    if (hideAfterMs) card.hideAfter(hideAfterMs, false);
  }
  function hideNotice() {
    if (noticeCard) noticeCard.hideAfter(0, false);
  }

  // src/jobs/queue.js
  var MAX_JOBS = 2;
  var MAX_QUEUE = 10;
  var activeJobs = /* @__PURE__ */ new Set();
  var jobQueue = [];
  var jobSeq = 0;
  var jobRunners = {};
  function registerJobRunners(map) {
    jobRunners = map || {};
  }
  function syncQueueCards() {
    for (let i = 0; i < jobQueue.length; i++) {
      jobQueue[i].card.set("排队中 · 前面还有 " + (i + 1) + " 个任务", null);
    }
  }
  function pumpJobs() {
    while (activeJobs.size < MAX_JOBS && jobQueue.length) {
      const job = jobQueue.shift();
      activeJobs.add(job);
      job.card.el.setAttribute("data-state", "running");
      runJob(job);
    }
    syncQueueCards();
  }
  function enqueueJob(ctx, type) {
    if (!ctx || !ctx.id) {
      toast("未找到推文信息", 3e3);
      return null;
    }
    if (activeJobs.size + jobQueue.length >= MAX_JOBS + MAX_QUEUE) {
      toast("任务队列已满，请稍候", 2500);
      return null;
    }
    const seq = ++jobSeq;
    const job = { seq, ctx, type, card: createToastCard({ job: seq }) };
    job.card.el.setAttribute("data-job-type", type);
    job.card.set("排队中…", null);
    jobQueue.push(job);
    pumpJobs();
    return job;
  }
  function enqueueGifJob(ctx) {
    return enqueueJob(ctx, "gif");
  }
  function enqueueVideoJob(ctx) {
    return enqueueJob(ctx, "video");
  }
  function enqueueImageJob(ctx) {
    return enqueueJob(ctx, "image");
  }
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
    try {
      const runner = jobRunners[job.type];
      if (!runner) throw new Error("未知任务类型：" + job.type);
      await runner(job);
    } catch (err) {
      console.error("[twgif]", err);
      const card = job.card;
      card.set((job.type === "gif" ? "生成失败：" : "保存失败：") + String(err && err.message || err), null);
      card.el.setAttribute("data-state", "failed");
      card.hideAfter(5e3, true);
    } finally {
      activeJobs.delete(job);
      pumpJobs();
    }
  }
  function activeJobCount() {
    return activeJobs.size;
  }
  function queuedJobCount() {
    return jobQueue.length;
  }

  // src/net/direct-download.js
  function canDirectDownload() {
    return typeof GM_download === "function";
  }
  function isDirectDownloadUnavailable(err) {
    const code = String(err && err.code || "");
    return code === "not_enabled" || code === "not_whitelisted" || code === "not_permitted" || code === "not_supported";
  }
  function makeDirectDownloadError(info) {
    const code = String(info && info.error || "not_succeeded");
    const status = Number(info && info.status) || 0;
    const err = new Error("视频下载失败" + (status ? " " + status : ""));
    err.code = code;
    err.status = status;
    if (info && info.details) err.details = String(info.details);
    return err;
  }
  function directDownload(url, filename, opts) {
    const options = opts || {};
    return new Promise((resolve, reject) => {
      let settled = false;
      const finishResolve = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const finishReject = (err) => {
        if (settled) return;
        settled = true;
        reject(err);
      };
      const req = {
        url,
        name: filename,
        saveAs: false,
        onprogress: (e) => {
          if (settled || !options.onProgress) return;
          const loaded = Number(e && e.loaded) || 0;
          const total = Number(e && e.total) || 0;
          try {
            options.onProgress(loaded, total);
          } catch (err) {
          }
        },
        onload: finishResolve,
        onerror: (info) => finishReject(makeDirectDownloadError(info)),
        ontimeout: () => finishReject(new Error("视频下载超时")),
        onabort: () => finishReject(new Error("已取消"))
      };
      if (options.headers) req.headers = options.headers;
      try {
        const handle = GM_download(req);
        if (handle && typeof handle.then === "function") {
          handle.then(finishResolve, (err) => {
            const wrapped = err instanceof Error ? err : new Error(String(err));
            finishReject(wrapped);
          });
        }
      } catch (err) {
        const wrapped = err instanceof Error ? err : new Error(String(err));
        if (!wrapped.code) wrapped.code = "not_supported";
        finishReject(wrapped);
      }
    });
  }

  // src/ui/quality-picker.js
  function showQualityPicker(variants) {
    return new Promise((resolve) => {
      const menuTheme2 = getMenuTheme();
      const bg = menuTheme2 && menuTheme2.bg && menuTheme2.bg !== "rgba(0, 0, 0, 0)" ? menuTheme2.bg : "#ffffff";
      const fg = menuTheme2 && menuTheme2.fg ? menuTheme2.fg : "#0f1419";
      const bd = menuTheme2 && menuTheme2.border ? menuTheme2.border : "rgba(0,0,0,0.15)";
      const dark = isDarkColor(bg);
      const itemBg = dark ? "rgba(255,255,255,0.07)" : "rgba(15,20,25,0.045)";
      const itemHover = dark ? "rgba(255,255,255,0.14)" : "rgba(15,20,25,0.09)";
      const muted = dark ? "rgba(231,233,234,0.68)" : "rgba(15,20,25,0.6)";
      const overlay = document.createElement("div");
      overlay.setAttribute("data-twgif-quality-picker", "1");
      overlay.style.cssText = [
        "position:fixed;inset:0;z-index:2147483646;display:flex;align-items:center;justify-content:center;",
        "padding:16px;box-sizing:border-box;background:rgba(0,0,0,0.35);"
      ].join("");
      const panel = document.createElement("div");
      panel.setAttribute("role", "dialog");
      panel.setAttribute("aria-modal", "true");
      panel.setAttribute("aria-label", "选择视频画质");
      panel.setAttribute("data-twgif-quality-panel", "1");
      panel.style.cssText = [
        "box-sizing:border-box;width:min(420px,100%);max-height:min(80vh,600px);overflow:auto;",
        `background:${bg};color:${fg};border:1px solid ${bd};border-radius:16px;padding:14px;`,
        "box-shadow:0 12px 32px rgba(0,0,0,.28);",
        'font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;'
      ].join("");
      const title = document.createElement("div");
      title.textContent = "选择视频画质";
      title.style.cssText = "font-size:15px;font-weight:700;line-height:20px;margin:2px 4px 10px;";
      panel.appendChild(title);
      let done = false;
      const onKey = (e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          finish(null);
        }
      };
      const finish = (value) => {
        if (done) return;
        done = true;
        document.removeEventListener("keydown", onKey, true);
        overlay.remove();
        resolve(value);
      };
      document.addEventListener("keydown", onKey, true);
      overlay.addEventListener("click", (e) => {
        if (e.target === overlay) finish(null);
      });
      const list = document.createElement("div");
      list.setAttribute("role", "listbox");
      list.setAttribute("aria-label", "视频画质列表");
      list.style.cssText = "display:flex;flex-direction:column;gap:8px;";
      variants.forEach((v, idx) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.setAttribute("role", "option");
        btn.setAttribute("data-twgif-quality", String(idx));
        btn.setAttribute("data-twgif-quality-url", v.url);
        btn.setAttribute("data-twgif-quality-bitrate", String(v.bitrate || 0));
        btn.setAttribute("data-twgif-quality-size", String(Math.round(v.sizeBytes || 0)));
        if (idx === 0) btn.setAttribute("data-twgif-quality-best", "1");
        btn.style.cssText = [
          "display:flex;flex-direction:column;align-items:flex-start;gap:3px;width:100%;box-sizing:border-box;",
          "appearance:none;-webkit-appearance:none;margin:0;font:inherit;text-align:left;cursor:pointer;",
          `border:1px solid ${idx === 0 ? "#1d9bf0" : bd};background:${itemBg};color:${fg};`,
          "border-radius:12px;padding:10px 12px;"
        ].join("");
        const top = document.createElement("div");
        top.style.cssText = "display:flex;align-items:center;gap:8px;flex-wrap:wrap;width:100%;";
        const q = document.createElement("span");
        q.textContent = v.quality || "视频";
        q.style.cssText = "font-size:14px;font-weight:700;line-height:18px;";
        top.appendChild(q);
        if (idx === 0) {
          const badge = document.createElement("span");
          badge.textContent = "最高画质";
          badge.style.cssText = [
            "font-size:11px;line-height:15px;font-weight:600;padding:1px 7px;border-radius:9999px;",
            "background:#1d9bf0;color:#fff;"
          ].join("");
          top.appendChild(badge);
        }
        const meta = document.createElement("div");
        const parts = [];
        if (v.width && v.height) parts.push(v.width + "×" + v.height);
        if (v.bitrate > 0) parts.push((v.bitrate / 1e6).toFixed(1) + " Mbps");
        parts.push(v.sizeBytes > 0 ? "预计约 " + formatEstimatedSize(v.sizeBytes) : "体积未知");
        meta.textContent = parts.join(" · ");
        meta.style.cssText = "font-size:12px;line-height:16px;color:" + muted + ";";
        btn.appendChild(top);
        btn.appendChild(meta);
        btn.addEventListener("mouseenter", () => {
          btn.style.background = itemHover;
        });
        btn.addEventListener("mouseleave", () => {
          btn.style.background = itemBg;
        });
        btn.addEventListener("focus", () => {
          btn.style.background = itemHover;
        });
        btn.addEventListener("blur", () => {
          btn.style.background = itemBg;
        });
        btn.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          finish(v);
        });
        list.appendChild(btn);
      });
      panel.appendChild(list);
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.setAttribute("data-twgif-quality-cancel", "1");
      cancel.textContent = "取消";
      cancel.style.cssText = [
        "display:block;width:100%;box-sizing:border-box;margin-top:10px;padding:9px 12px;",
        `border:1px solid ${bd};border-radius:9999px;background:transparent;color:${fg};`,
        "font:inherit;font-size:13px;font-weight:600;cursor:pointer;"
      ].join("");
      cancel.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        finish(null);
      });
      panel.appendChild(cancel);
      overlay.appendChild(panel);
      document.body.appendChild(overlay);
    });
  }

  // src/output/save.js
  var downloadChain = Promise.resolve();
  function saveBlob(blob, filename) {
    const run = downloadChain.then(async () => {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      a.style.display = "none";
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        URL.revokeObjectURL(a.href);
        a.remove();
      }, 15e3);
      await sleep(400);
    });
    downloadChain = run.catch(() => {
    });
    return run;
  }

  // src/jobs/video-job.js
  async function resolveVideoCandidates(ctx) {
    const rawCandidates = Array.isArray(ctx.candidates) && ctx.candidates.length ? ctx.candidates : [{ id: ctx.id, author: ctx.author }];
    const candidates = rawCandidates.filter((c) => c && c.id);
    let lastErr = null;
    for (const cand of candidates) {
      try {
        const info = await resolveMediaCached(cand.id);
        return { info, candidate: cand };
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr || new Error("这条推文没有视频/GIF");
  }
  async function startVideoSave(ctx) {
    if (!ctx || !ctx.id) {
      toast("未找到推文信息", 3e3);
      return;
    }
    if (ctxLiveVideoURL(ctx)) {
      enqueueVideoJob(ctx);
      return;
    }
    toast("正在获取画质…", 0, "indeterminate");
    let resolved;
    try {
      resolved = await resolveVideoCandidates(ctx);
    } catch (err) {
      hideNotice();
      toast("保存失败：" + String(err && err.message || err), 5e3);
      return;
    }
    hideNotice();
    const info = resolved.info;
    const candidate = resolved.candidate;
    let details = [];
    if (Array.isArray(info.variantDetails) && info.variantDetails.length) {
      details = info.variantDetails.slice();
    } else {
      const urls = info.variants && info.variants.length ? info.variants : [info.url];
      details = urls.map((url, i) => ({
        url,
        bitrate: 0,
        width: 0,
        height: 0,
        durationMs: 0,
        quality: urls.length > 1 ? i === 0 ? "高码率" : "较低码率" : "视频",
        sizeBytes: 0
      }));
    }
    const target = { id: String(candidate.id), author: cleanAuthor(candidate.author) };
    let chosen = details[0];
    if (details.length > 1) {
      if (getVideoQualityPref() === "ask") {
        chosen = await showQualityPicker(details);
        if (!chosen) return;
      } else {
        chosen = pickVariantByPreference(details, getVideoQualityPref()) || details[0];
      }
    }
    const jobCtx = Object.assign({}, ctx, {
      id: target.id,
      author: target.author,
      videoURL: chosen.url
    });
    enqueueVideoJob(jobCtx);
  }
  async function downloadVideo(card, url, opts) {
    card.set("正在下载视频…", 0);
    const entry = startDownloadEntry(url, {
      pinned: true,
      ignoreSizeLimit: !!(opts && opts.ignoreSizeLimit)
    });
    entry.pinned = true;
    const unsub = subscribeDownload(entry, (loaded, total) => {
      if (total > 0) card.set("正在下载视频…", loaded / total * 100);
      else card.set("正在下载视频…", "indeterminate");
    });
    try {
      return await entry.promise;
    } finally {
      unsub();
    }
  }
  function bindDirectProgress(card) {
    return (loaded, total) => {
      if (total > 0) card.set("正在下载视频…", loaded / total * 100);
      else card.set("正在下载视频…", "indeterminate");
    };
  }
  async function directDownloadAttempt(url, filename, card, headers) {
    card.set("正在下载视频…", 0);
    await directDownload(url, filename, {
      headers,
      onProgress: bindDirectProgress(card)
    });
  }
  async function directDownloadWithRetry(url, filename, card) {
    try {
      await directDownloadAttempt(url, filename, card, { Referer: "https://x.com/" });
      return;
    } catch (err) {
      if (isDirectDownloadUnavailable(err)) throw err;
    }
    await sleep(350);
    await directDownloadAttempt(url, filename, card, null);
  }
  async function saveVideoDirect(ctx, card) {
    let target = { id: String(ctx.id), author: cleanAuthor(ctx.author) };
    const tryUrl = async (url) => {
      const filename = target.author + "_" + target.id + ".mp4";
      abortRunningDownload(url);
      await directDownloadWithRetry(url, filename, card);
      return filename;
    };
    let lastErr = null;
    const direct = ctxLiveVideoURL(ctx);
    if (direct) {
      try {
        return await tryUrl(direct);
      } catch (err) {
        if (isDirectDownloadUnavailable(err)) throw err;
        lastErr = err;
        console.warn("[twgif] 直链保存失败，回退接口解析", err);
      }
    }
    card.set("正在解析…", "indeterminate");
    const resolved = await resolveVideoCandidates(ctx);
    const info = resolved.info;
    const candidate = resolved.candidate;
    target = { id: String(candidate.id), author: cleanAuthor(candidate.author) };
    const variants = info.variants && info.variants.length ? info.variants.slice() : [info.url];
    for (let i = 0; i < variants.length; i++) {
      try {
        return await tryUrl(variants[i]);
      } catch (err) {
        if (isDirectDownloadUnavailable(err)) throw err;
        lastErr = err;
      }
    }
    try {
      const tried = new Set(variants);
      const fresh = await resolveMediaFresh(candidate.id);
      const freshVariants = (fresh.variants && fresh.variants.length ? fresh.variants : [fresh.url]).filter((u) => !tried.has(u));
      for (let i = 0; i < freshVariants.length; i++) {
        try {
          return await tryUrl(freshVariants[i]);
        } catch (err) {
          if (isDirectDownloadUnavailable(err)) throw err;
          lastErr = err;
        }
      }
    } catch (err) {
      if (isDirectDownloadUnavailable(err)) throw err;
      if (!lastErr) lastErr = err;
    }
    throw lastErr || new Error("这条推文没有视频/GIF");
  }
  async function acquireVideoBuffer(ctx, card, opts) {
    let videoBuffer = null;
    let target = { id: ctx.id, author: cleanAuthor(ctx.author) };
    let lastDlErr = null;
    const liveVideoURL = ctxLiveVideoURL(ctx);
    if (liveVideoURL) {
      try {
        videoBuffer = await downloadVideo(card, liveVideoURL, opts);
      } catch (err) {
        if (isSizeLimitError(err)) throw err;
        console.warn("[twgif] 直链下载失败，回退接口解析", err);
      }
    }
    if (!videoBuffer) {
      card.set("正在解析…", "indeterminate");
      const resolved = await resolveVideoCandidates(ctx);
      const mediaInfo = resolved.info;
      const candidate = resolved.candidate;
      target = { id: String(candidate.id), author: cleanAuthor(candidate.author) };
      const variants = mediaInfo.variants && mediaInfo.variants.length ? mediaInfo.variants.slice() : [mediaInfo.url];
      for (let i = 0; i < variants.length && !videoBuffer; i++) {
        try {
          videoBuffer = await downloadVideo(card, variants[i], opts);
        } catch (err) {
          lastDlErr = err;
          if (isSizeLimitError(err)) throw err;
          if (!isRetryableDownloadError(err)) throw err;
        }
      }
      if (!videoBuffer) {
        try {
          const tried = new Set(variants);
          const fresh = await resolveMediaFresh(candidate.id);
          const freshVariants = (fresh.variants && fresh.variants.length ? fresh.variants : [fresh.url]).filter((u) => !tried.has(u));
          for (let i = 0; i < freshVariants.length && !videoBuffer; i++) {
            try {
              videoBuffer = await downloadVideo(card, freshVariants[i], opts);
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
      if (!videoBuffer) throw lastDlErr || new Error("这条推文没有视频/GIF");
    }
    return { videoBuffer, target };
  }
  function markVideoSaved(card, filename) {
    card.el.setAttribute("data-saved", "saved");
    card.el.setAttribute("data-clipboard", "off");
    card.el.setAttribute("data-clipboard-formats", "none");
    card.set("已保存 " + filename, null);
    card.el.setAttribute("data-state", "done");
    card.hideAfter(3e3, true);
  }
  async function runVideoJobTask(job) {
    const { ctx, card } = job;
    if (canDirectDownload()) {
      try {
        const filename2 = await saveVideoDirect(ctx, card);
        markVideoSaved(card, filename2);
        return;
      } catch (err) {
        if (!isDirectDownloadUnavailable(err)) {
          console.warn("[twgif] 直链落盘失败，回退内存下载", err);
        } else {
          console.warn("[twgif] GM_download 不可用，回退内存下载", err);
        }
      }
    }
    const { videoBuffer, target } = await acquireVideoBuffer(ctx, card, { ignoreSizeLimit: true });
    const videoBlob = new Blob([videoBuffer], { type: "video/mp4" });
    const filename = target.author + "_" + target.id + ".mp4";
    await saveBlob(videoBlob, filename);
    markVideoSaved(card, filename);
  }

  // src/ui/menu.js
  var lastCtx = null;
  function getLastCtx() {
    return lastCtx;
  }
  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== "hidden" && cs.display !== "none";
  }
  function findMediaAtPoint(x, y, target) {
    if (typeof document.elementsFromPoint === "function") {
      const els = document.elementsFromPoint(x, y);
      for (const el of els) {
        if (!el || el.nodeType !== 1) continue;
        if (el.tagName === "VIDEO") return { kind: "video", el };
        if (el.tagName === "IMG" && isTweetImage(el)) return { kind: "image", el };
        if (el.querySelectorAll) {
          const vids = el.querySelectorAll("video");
          if (vids.length === 1) {
            const r = vids[0].getBoundingClientRect();
            if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return { kind: "video", el: vids[0] };
          }
          for (const img of el.querySelectorAll("img")) {
            if (!isTweetImage(img)) continue;
            const r = img.getBoundingClientRect();
            if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return { kind: "image", el: img };
          }
        }
      }
    }
    if (target && target.closest) {
      const img = target.closest("img");
      if (img && isTweetImage(img)) return { kind: "image", el: img };
      const art = target.closest("article");
      if (art) {
        const v = art.querySelector("video");
        if (v) return { kind: "video", el: v };
        for (const im of art.querySelectorAll("img")) {
          if (isTweetImage(im)) return { kind: "image", el: im };
        }
      }
    }
    return null;
  }
  function downloadIconSVG() {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("xmlns", NS);
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "1em");
    svg.setAttribute("height", "1em");
    svg.setAttribute("fill", "currentColor");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("data-icon", "icon-download");
    svg.setAttribute("display", "flex");
    const path = document.createElementNS(NS, "path");
    path.setAttribute(
      "d",
      "M11 3a1 1 0 0 1 2 0v9.586l2.293-2.293a1 1 0 0 1 1.414 1.414l-4 4a1 1 0 0 1-1.414 0l-4-4a1 1 0 1 1 1.414-1.414L11 12.586V3Zm-8 12a1 1 0 0 1 1 1v2h14v-2a1 1 0 1 1 2 0v3a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1Z"
    );
    svg.appendChild(path);
    return svg;
  }
  var MENU_INJECT = {
    gif: { attr: "1", text: "保存 GIF 图片" },
    video: { attr: "video", text: "保存视频" },
    image: { attr: "image", text: "保存图片" }
  };
  var menuHoverStates = /* @__PURE__ */ new WeakMap();
  function getMenuHoverState(menu) {
    let state = menuHoverStates.get(menu);
    if (!state) {
      state = { bg: null, probed: false, watchers: [] };
      menuHoverStates.set(menu, state);
    }
    return state;
  }
  function startMenuHoverProbe(styleAnchor, state) {
    if (!styleAnchor || state.probed) return;
    state.probed = true;
    try {
      const baseBg = getComputedStyle(styleAnchor).backgroundColor;
      styleAnchor.dispatchEvent(new MouseEvent("mouseover", {
        bubbles: true,
        cancelable: true,
        relatedTarget: document.body
      }));
      const startedAt = typeof performance !== "undefined" && performance.now ? performance.now() : Date.now();
      let lastBg = null;
      let stable = 0;
      const finish = () => {
        try {
          styleAnchor.dispatchEvent(new MouseEvent("mouseout", {
            bubbles: true,
            cancelable: true,
            relatedTarget: document.body
          }));
        } catch (e) {
        }
      };
      const done = (bg) => {
        finish();
        if (hasPaint(bg) && bg !== baseBg) {
          state.bg = bg;
          for (const fn of state.watchers) {
            try {
              fn();
            } catch (e) {
            }
          }
        }
      };
      const tick = () => {
        if (!styleAnchor.isConnected) return;
        const now = typeof performance !== "undefined" && performance.now ? performance.now() : Date.now();
        const bg = getComputedStyle(styleAnchor).backgroundColor;
        if (hasPaint(bg) && bg !== baseBg) {
          if (bg === lastBg) stable++;
          else {
            stable = 0;
            lastBg = bg;
          }
          if (stable >= 4) {
            done(bg);
            return;
          }
        }
        if (now - startedAt > 1200) {
          done(hasPaint(bg) && bg !== baseBg ? bg : null);
          return;
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    } catch (e) {
    }
  }
  function findMenuLabel(item, anchorLabel) {
    const els = Array.from(item.querySelectorAll("div, span")).filter((el) => (el.textContent || "").trim() === anchorLabel);
    if (els.length) return els[els.length - 1];
    return Array.from(item.querySelectorAll("div, span")).find((el) => anchorLabel && (el.textContent || "").trim().includes(anchorLabel)) || null;
  }
  function makeMenuItem(anchorItem, ctx, opts) {
    const requested = opts && opts.kind;
    const kind = requested === "video" || requested === "image" ? requested : "gif";
    const meta = MENU_INJECT[kind];
    const item = anchorItem.cloneNode(true);
    item.removeAttribute("id");
    item.setAttribute("data-twgif-menu", meta.attr);
    const anchorLabel = (opts && opts.anchorLabel ? opts.anchorLabel : anchorItem.textContent || "").trim();
    const label = findMenuLabel(item, anchorLabel);
    if (label) label.textContent = meta.text;
    else item.textContent = meta.text;
    const oldIcon = item.querySelector("svg");
    if (oldIcon) oldIcon.replaceWith(downloadIconSVG());
    const hoverState = opts && opts.hoverState;
    const applyHoverBg = () => {
      if (hoverState && hoverState.bg) item.style.backgroundColor = hoverState.bg;
    };
    const highlight = () => {
      item.setAttribute("data-highlighted", "");
      applyHoverBg();
    };
    const unhighlight = () => {
      item.removeAttribute("data-highlighted");
      item.style.backgroundColor = "";
    };
    const onHover = () => {
      highlight();
      if (kind === "video") return;
      try {
        prefetchForCtx(ctx);
      } catch (err) {
      }
    };
    item.addEventListener("mouseenter", onHover);
    item.addEventListener("mouseleave", unhighlight);
    item.addEventListener("focus", onHover);
    item.addEventListener("blur", unhighlight);
    if (hoverState) {
      hoverState.watchers.push(() => {
        if (item.hasAttribute("data-highlighted")) applyHoverBg();
      });
    }
    item.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      pinCtxPrefetch(ctx);
      closeXMenu();
      stopMenuObservation();
      if (!ctx || !ctx.id) {
        toast("未找到推文信息", 3e3);
        return;
      }
      if (kind === "video") startVideoSave(ctx);
      else if (kind === "image") enqueueImageJob(ctx);
      else enqueueGifJob(ctx);
    });
    item.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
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
      setMenuTheme({ bg: ms.backgroundColor, fg: is.color, border: ms.borderColor });
    } catch (e) {
    }
  }
  var GIF_NATIVE_RE = /复制\s*GIF\s*(地址|链接)|copy\s+gif\s+(address|link)/i;
  var VIDEO_NATIVE_RE = /复制\s*视频\s*(地址|链接)|copy\s+video\s+(address|link)/i;
  var IMAGE_NATIVE_RE = /复制\s*图片\s*(地址|链接)|copy\s+image\s+(address|link)/i;
  function enhanceMenus() {
    if (!lastCtx) return false;
    let found = false;
    document.querySelectorAll('[role="menu"]').forEach((menu) => {
      if (!isVisible(menu)) return;
      const items = Array.from(menu.querySelectorAll('[role="menuitem"]'));
      if (!items.length) return;
      found = true;
      const nativeItems = items.filter((it) => !it.hasAttribute("data-twgif-menu"));
      if (!nativeItems.length) return;
      const gifNative = nativeItems.find((it) => GIF_NATIVE_RE.test((it.textContent || "").trim())) || null;
      const videoNative = nativeItems.find((it) => VIDEO_NATIVE_RE.test((it.textContent || "").trim())) || null;
      const imageNative = nativeItems.find((it) => IMAGE_NATIVE_RE.test((it.textContent || "").trim())) || null;
      const isImageCtx = lastCtx.kind === "image";
      const styleAnchor = isImageCtx ? imageNative || nativeItems[0] : gifNative || videoNative || nativeItems[0];
      captureTheme(menu, styleAnchor);
      const hoverState = getMenuHoverState(menu);
      if (isImageCtx) {
        if (!menu.querySelector('[data-twgif-menu="image"]')) {
          const anchor = imageNative || nativeItems[0];
          const imageItem = makeMenuItem(anchor, lastCtx, {
            kind: "image",
            anchorLabel: (anchor.textContent || "").trim(),
            hoverState
          });
          anchor.insertAdjacentElement("afterend", imageItem);
        }
        startMenuHoverProbe(styleAnchor, hoverState);
        return;
      }
      const hasGif = !!menu.querySelector('[data-twgif-menu="1"]');
      const hasVideo = !!menu.querySelector('[data-twgif-menu="video"]');
      if (gifNative && !hasGif) {
        const gifItem = makeMenuItem(gifNative, lastCtx, {
          kind: "gif",
          anchorLabel: (gifNative.textContent || "").trim(),
          hoverState
        });
        gifNative.insertAdjacentElement("afterend", gifItem);
      }
      if (!hasVideo) {
        const videoItem = makeMenuItem(styleAnchor, lastCtx, {
          kind: "video",
          anchorLabel: (styleAnchor.textContent || "").trim(),
          hoverState
        });
        if (gifNative) {
          const gifInjected = menu.querySelector('[data-twgif-menu="1"]');
          (gifInjected || gifNative).insertAdjacentElement("afterend", videoItem);
        } else if (videoNative) {
          videoNative.insertAdjacentElement("afterend", videoItem);
        } else {
          styleAnchor.insertAdjacentElement("afterend", videoItem);
        }
      }
      startMenuHoverProbe(styleAnchor, hoverState);
    });
    if (found) menuSeen = true;
    return found;
  }
  function closeXMenu() {
    const targets = [document.activeElement, document, document.body];
    for (const t of targets) {
      if (!t || typeof t.dispatchEvent !== "function") continue;
      t.dispatchEvent(new KeyboardEvent("keydown", {
        key: "Escape",
        code: "Escape",
        keyCode: 27,
        which: 27,
        bubbles: true,
        cancelable: true
      }));
    }
  }
  var menuTimer = null;
  var menuObserverActive = false;
  var menuSeen = false;
  var menuFallbackTimer = null;
  var menuObserver = new MutationObserver(() => {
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
        attributeFilter: ["data-open"]
      });
      menuObserverActive = true;
    }
    menuSeen = false;
    if (menuFallbackTimer) clearTimeout(menuFallbackTimer);
    menuFallbackTimer = setTimeout(() => {
      menuFallbackTimer = null;
      if (!menuSeen) stopMenuObservation();
    }, 3e3);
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
  function initMenuListeners() {
    document.addEventListener("contextmenu", (e) => {
      try {
        cancelHoverPrefetches();
        stopMenuObservation();
        const media = findMediaAtPoint(e.clientX, e.clientY, e.target);
        if (!media) {
          lastCtx = null;
          return;
        }
        menuHoverStates = /* @__PURE__ */ new WeakMap();
        const targets = collectTweetTargets(media.el);
        const primary = targets[0] || null;
        const isImage = media.kind === "image";
        lastCtx = primary ? {
          kind: media.kind,
          id: primary.id,
          author: primary.author,
          candidates: targets,
          videoURL: isImage ? null : directVideoURL(media.el),
          imageURL: isImage ? directImageURL(media.el) : null,
          video: isImage ? null : media.el,
          image: isImage ? media.el : null
        } : null;
        if (lastCtx) {
          startMenuObservation();
          prefetchResolveForCtx(lastCtx);
        }
        setTimeout(enhanceMenus, 30);
        setTimeout(enhanceMenus, 150);
        setTimeout(enhanceMenus, 450);
      } catch (err) {
        console.error("[twgif] contextmenu", err);
      }
    }, true);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        cancelHoverPrefetches();
        stopMenuObservation();
      }
    }, true);
    document.addEventListener("pointerdown", (e) => {
      const t = e.target;
      if (t && t.closest && t.closest("[data-twgif-menu]")) return;
      cancelHoverPrefetches();
      stopMenuObservation();
    }, true);
    window.addEventListener("scroll", (e) => {
      const t = e.target;
      if (t && t.closest && t.closest('[role="menu"]')) return;
      cancelHoverPrefetches();
      stopMenuObservation();
    }, true);
    window.addEventListener("pagehide", () => {
      cancelHoverPrefetches();
      stopMenuObservation();
    }, true);
  }

  // src/jobs/gif-job.js
  async function runGifJobTask(job) {
    const { ctx, card } = job;
    let objectURL = null;
    try {
      const { videoBuffer, target } = await acquireVideoBuffer(ctx, card);
      const videoBlob = new Blob([videoBuffer], { type: "video/mp4" });
      if (videoBlob.size > getCfg().maxMB * 1024 * 1024) throw sizeLimitError();
      objectURL = URL.createObjectURL(videoBlob);
      const gif = await videoToGif(objectURL, (stage, done, total) => {
        if (stage === "palette") {
          card.set("正在取色…", done / total * 100);
        } else {
          card.set("正在生成 GIF…", done / total * 100);
        }
      }, { cooperative: activeJobCount() > 1 });
      const filename = target.author + "_" + target.id + ".gif";
      const saved = isSaveFileEnabled();
      if (saved) await saveBlob(new Blob([gif], { type: "image/gif" }), filename);
      const copyEnabled = isAutoCopyEnabled();
      const copyResult = copyEnabled ? await copyGifToClipboard(gif, filename) : null;
      const copied = !!(copyResult && copyResult.ok);
      card.el.setAttribute("data-saved", saved ? "saved" : "skipped");
      card.el.setAttribute("data-clipboard", copyEnabled ? copied ? "copied" : "failed" : "off");
      card.el.setAttribute("data-clipboard-formats", copied ? copyResult.formats.join("+") : "none");
      let doneText;
      let doneOk = true;
      if (copied) {
        doneText = saved ? "已保存 " + filename + " · 已复制" : "已复制 " + filename;
      } else if (saved) {
        doneText = "已保存 " + filename;
      } else if (copyEnabled) {
        doneText = "复制失败：" + filename + "（未保存文件）";
        doneOk = false;
        console.warn("[twgif] 剪贴板复制失败，且保存文件已关闭");
      } else {
        doneText = "已生成 " + filename + "（保存与复制均已关闭）";
      }
      card.set(doneText, null);
      card.el.setAttribute("data-state", doneOk ? "done" : "failed");
      card.hideAfter(doneOk ? 3e3 : 5e3, true);
    } finally {
      if (objectURL) URL.revokeObjectURL(objectURL);
    }
  }

  // src/jobs/image-job.js
  async function runImageJobTask(job) {
    const { ctx, card } = job;
    const target = { id: ctx.id, author: cleanAuthor(ctx.author) };
    const imageURL = ctxLiveImageURL(ctx);
    if (!imageURL) throw new Error("未找到图片地址");
    card.set("正在下载图片…", 0);
    const downloaded = await downloadImage(imageURL, (loaded, total) => {
      card.set("正在下载图片…", total > 0 ? loaded / total * 100 : "indeterminate");
    });
    const mime = downloaded.mime;
    const filename = target.author + "_" + target.id + "." + extensionForImageMime(mime);
    const saved = isImageSaveFileEnabled();
    if (saved) await saveBlob(new Blob([downloaded.buffer], { type: mime }), filename);
    const copyEnabled = isAutoCopyEnabled();
    if (copyEnabled) card.set("正在处理图片…", "indeterminate");
    const copyResult = copyEnabled ? await copyImageToClipboard(downloaded.buffer, mime, filename) : null;
    const copied = !!(copyResult && copyResult.ok);
    card.el.setAttribute("data-saved", saved ? "saved" : "skipped");
    card.el.setAttribute("data-clipboard", copyEnabled ? copied ? "copied" : "failed" : "off");
    card.el.setAttribute("data-clipboard-formats", copied ? copyResult.formats.join("+") : "none");
    let doneText;
    let doneOk = true;
    if (copied) {
      doneText = saved ? "已保存 " + filename + " · 已复制" : "已复制 " + filename;
    } else if (saved) {
      doneText = "已保存 " + filename;
    } else if (copyEnabled) {
      doneText = "复制失败：" + filename + "（未保存文件）";
      doneOk = false;
      console.warn("[twgif] 图片剪贴板复制失败，且保存图片已关闭");
    } else {
      doneText = "已下载 " + filename + "（保存与复制均已关闭）";
    }
    card.set(doneText, null);
    card.el.setAttribute("data-state", doneOk ? "done" : "failed");
    card.hideAfter(doneOk ? 3e3 : 5e3, true);
  }

  // src/settings-menu.js
  function registerSettingsMenu() {
    GM_registerMenuCommand("切换自动复制到剪贴板", () => {
      setAutoCopy(!isAutoCopyEnabled());
      alert("生成后自动复制到剪贴板：" + (isAutoCopyEnabled() ? "已开启" : "已关闭"));
    });
    GM_registerMenuCommand("切换保存 GIF 文件", () => {
      setSaveFile(!isSaveFileEnabled());
      alert("生成后保存 GIF 文件：" + (isSaveFileEnabled() ? "已开启" : "已关闭"));
    });
    GM_registerMenuCommand("切换保存图片文件", () => {
      setImageSaveFile(!isImageSaveFileEnabled());
      alert("生成后保存图片文件：" + (isImageSaveFileEnabled() ? "已开启" : "已关闭"));
    });
    GM_registerMenuCommand("设置默认视频画质", () => {
      const keys = Object.keys(VIDEO_QUALITY_MODES);
      const cur = getVideoQualityPref();
      const lines = keys.map((k, i) => i + 1 + ". " + VIDEO_QUALITY_MODES[k] + (k === cur ? "（当前）" : "")).join("\n");
      const ans = prompt(
        "默认视频画质（输入序号或名称；每次询问=弹窗选择）\n" + lines,
        String(keys.indexOf(cur) + 1)
      );
      if (ans === null) return;
      const raw = String(ans).trim();
      let key = null;
      if (/^\d+$/.test(raw)) {
        const idx = Number(raw) - 1;
        if (idx >= 0 && idx < keys.length) key = keys[idx];
      } else {
        const lower = raw.toLowerCase();
        key = keys.find((k) => k === raw || VIDEO_QUALITY_MODES[k] === raw || VIDEO_QUALITY_MODES[k].toLowerCase() === lower) || null;
      }
      if (!key) {
        alert("无效选项，保持：" + VIDEO_QUALITY_MODES[getVideoQualityPref()]);
        return;
      }
      setVideoQualityPref(key);
      alert("默认视频画质：" + VIDEO_QUALITY_MODES[getVideoQualityPref()]);
    });
    GM_registerMenuCommand("设置 GIF 参数", () => {
      const cur = getCfg();
      const w = parseInt(prompt("GIF 宽度（像素，建议 320–720）", String(cur.width)), 10);
      if (!w || w < 80) return;
      const f = parseInt(prompt("帧率（建议 8–20）", String(cur.fps)), 10);
      if (!f || f < 2) return;
      const s = parseFloat(prompt("最长截取秒数", String(cur.maxSeconds)));
      if (!s || s <= 0) return;
      const m = parseFloat(prompt("GIF 转码视频体积上限（MB，仅影响生成 GIF，保存视频不受此限制）", String(cur.maxMB)));
      if (!m || m <= 0) return;
      const next = {
        width: Math.min(1080, w),
        fps: Math.min(30, f),
        maxSeconds: Math.min(60, s),
        maxMB: Math.min(500, m)
      };
      setCfg(next);
      GM_setValue("twgif.config", next);
      alert("已保存：" + next.width + "px / " + next.fps + "fps / " + next.maxSeconds + "s / GIF 体积上限 " + next.maxMB + "MB");
    });
  }

  // src/main.js
  registerJobRunners({
    gif: runGifJobTask,
    video: runVideoJobTask,
    image: runImageJobTask
  });
  initMenuListeners();
  registerSettingsMenu();
  if (typeof window !== "undefined" && window.__TWGIF_TEST__) {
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
        clearDownloadCache();
        clearResolveCache();
      },
      downloadEntryState,
      cacheSizes: () => ({ resolve: resolveCacheSize(), download: downloadCacheSize() }),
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
      isAutoCopyEnabled,
      isSaveFileEnabled,
      isImageSaveFileEnabled,
      MAX_JOBS,
      activeJobCount,
      queuedJobCount,
      get cfg() {
        return getCfg();
      },
      get lastCtx() {
        return getLastCtx();
      }
    };
  }
})();
