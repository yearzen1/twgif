// 下载：同 URL 预取/并发复用缓存、页面 fetch 优先、GM 403 重试、超限提前中止；以及图片下载
import { sleep } from '../core/async.js';
import { getCfg } from '../config.js';
import { rawGmRequest } from './gm.js';
import { normalizeImageMime } from '../media/image-source.js';

const DOWNLOAD_CACHE_TTL = 60 * 1000;
const DOWNLOAD_CACHE_MAX_ENTRIES = 3;
const DOWNLOAD_CACHE_MAX_BYTES = 32 * 1024 * 1024;
const DOWNLOAD_RETRY_DELAY_MS = 350;
const downloadEntries = new Map(); // url -> entry（进行中或已完成缓存）

export function sizeLimitError() {
  const err = new Error('GIF 转码视频超过 ' + getCfg().maxMB + 'MB 限制');
  err.code = 'SIZE_LIMIT';
  return err;
}

function makeVideoDownloadError(status) {
  const err = new Error('视频下载失败 ' + status);
  err.status = status;
  return err;
}

export function isRetryableDownloadError(err) {
  const st = (err && err.status) || 0;
  return st === 403 || st === 429 || st >= 500;
}

export function isSizeLimitError(err) {
  return !!(err && (err.code === 'SIZE_LIMIT' ||
    /^(?:GIF 转码)?视频超过 /.test(String(err.message || ''))));
}

function limitBytesFor(entry) {
  return entry && entry.ignoreSizeLimit ? Infinity : getCfg().maxMB * 1024 * 1024;
}

function exceedsSizeLimit(loaded, total, entry) {
  const maxBytes = limitBytesFor(entry);
  return (total > 0 && total > maxBytes) || (loaded > maxBytes);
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
      if (exceedsSizeLimit(loaded, total, entry)) {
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
    if (byteLength > limitBytesFor(entry)) throw sizeLimitError();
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
async function pageFetchAttempt(url, onProgress, setAbort, entry) {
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
  if (exceedsSizeLimit(0, total, entry)) throw sizeLimitError();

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
      if (exceedsSizeLimit(loaded, total, entry)) {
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
    if (loaded > limitBytesFor(entry)) throw sizeLimitError();
    return out.buffer;
  }

  let buf;
  try {
    buf = await res.arrayBuffer();
  } catch (err) {
    throw new Error('页面下载失败');
  }
  if (buf.byteLength > limitBytesFor(entry)) throw sizeLimitError();
  onProgress(buf.byteLength, buf.byteLength);
  return buf;
}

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
export async function downloadImage(url, onProgress) {
  if (canUsePageFetch() && /^https?:\/\/pbs\.twimg\.com\//i.test(url)) {
    try {
      return await pageFetchImage(url, onProgress);
    } catch (err) { /* 页面 fetch 失败/CORS 时回退 GM */ }
  }
  return gmFetchImage(url, onProgress);
}

export function evictDownloadEntry(entry) {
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

export function abortDownloadEntry(entry, reason) {
  if (!entry || entry.status !== 'running' || entry.aborted) return;
  entry.aborted = true;
  if (downloadEntries.get(entry.url) === entry) downloadEntries.delete(entry.url);
  try {
    if (entry.abortCurrent) entry.abortCurrent(reason || new Error('已取消'));
  } catch (e) { /* ignore */ }
}

export function abortRunningDownload(url) {
  const entry = downloadEntries.get(url);
  if (entry && entry.status === 'running') abortDownloadEntry(entry);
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
          buf = await pageFetchAttempt(entry.url, onProgress, setAbort, entry);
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
      if (size > limitBytesFor(entry)) throw sizeLimitError();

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
export function startDownloadEntry(url, opts) {
  pruneDownloadCache();
  const ignoreSizeLimit = !!(opts && opts.ignoreSizeLimit);
  const existing = downloadEntries.get(url);
  if (existing && (existing.status === 'running' || existing.status === 'done')) {
    // 进行中的任务若限制口径不同（视频落盘回退不限体积 / GIF 限体积），中止旧任务按新口径重下
    if (existing.status === 'done' || !!existing.ignoreSizeLimit === ignoreSizeLimit) {
      return existing;
    }
    abortDownloadEntry(existing);
  }
  if (existing && existing.status !== 'running') evictDownloadEntry(existing);
  const entry = {
    url,
    status: 'running',
    loaded: 0,
    total: 0,
    bytes: null,
    listeners: new Set(),
    pinned: !!(opts && opts.pinned),
    ignoreSizeLimit,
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

export function subscribeDownload(entry, fn) {
  entry.listeners.add(fn);
  if (entry.loaded > 0 || entry.total > 0) {
    try { fn(entry.loaded, entry.total || 0); } catch (e) { /* ignore */ }
  }
  return () => entry.listeners.delete(fn);
}

export function clearDownloadCache() {
  for (const e of Array.from(downloadEntries.values())) {
    if (e.cleanupTimer) { clearTimeout(e.cleanupTimer); e.cleanupTimer = null; }
    if (e.status === 'running') abortDownloadEntry(e);
    else evictDownloadEntry(e);
  }
  downloadEntries.clear();
}

export function downloadEntryState(url) {
  const e = downloadEntries.get(url);
  return e ? { status: e.status, loaded: e.loaded, total: e.total, pinned: e.pinned } : null;
}

export function downloadCacheSize() {
  return downloadEntries.size;
}
