// 推文媒体解析：tweet-result 签名、变体排序与画质估算、解析缓存、DOM 直链提取
import { gmRequest } from '../net/gm.js';

// 2026-12-19 起 tweet-result 要求由推文 ID 派生的签名参数 + Origin: https://platform.twitter.com
// 移植自 vercel/react-tweet PR #229 的 getSignature，保证与 X embed 发出的参数一致
export function getSignature(id) {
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

export function formatEstimatedSize(bytes) {
  if (!(bytes > 0)) return '';
  if (bytes >= 1024 * 1024) {
    const mb = bytes / (1024 * 1024);
    return (mb >= 100 ? mb.toFixed(0) : mb.toFixed(1)) + ' MB';
  }
  return Math.max(1, Math.round(bytes / 1024)) + ' KB';
}

// 按默认档位选变体：details 已按码率从高到低排序；分辨率档选不大于上限的最高码率变体
export function pickVariantByPreference(details, pref) {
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
export async function resolveMediaInfo(id) {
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

export async function resolveMediaURL(id) {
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
export function resolveMediaCached(id) {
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
export function resolveMediaFresh(id) {
  const key = String(id);
  return storeResolvePromise(key, resolveMediaInfo(key));
}

export function clearResolveCache() {
  resolveCache.clear();
}

export function resolveCacheSize() {
  return resolveCache.size;
}

// 优先用页面 <video> 上的直链：X 的动画 GIF 元素 src 就是 video.twimg.com/tweet_video/*.mp4，
// 可以跳过 tweet-result 接口请求；若播放器把 src 换成 blob:，还能从封面图推导同名 mp4。
export function directVideoURL(video) {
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
