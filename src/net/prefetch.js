// 右键解析 + 悬停预下载：悬停菜单项提前下载，点击时接管，菜单关闭时取消未接管预取
import { resolveMediaCached, directVideoURL } from '../api/tweet-media.js';
import { directImageURL } from '../media/image-source.js';
import { startDownloadEntry, abortDownloadEntry } from './download-cache.js';

const HOVER_PREFETCH_CANCEL_MS = 15000;
const ctxPrefetch = new WeakMap();
const hoverPrefetchSessions = new Set();

export function ctxLiveVideoURL(ctx) {
  if (!ctx) return null;
  return (ctx.video && ctx.video.isConnected && directVideoURL(ctx.video)) || ctx.videoURL || null;
}

export function ctxLiveImageURL(ctx) {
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
export function prefetchResolveForCtx(ctx) {
  if (!ctx || !ctx.id || ctx.kind === 'image') return;
  if (ctxLiveVideoURL(ctx)) return;
  const cand = (Array.isArray(ctx.candidates) && ctx.candidates[0]) || { id: ctx.id, author: ctx.author };
  if (!cand || !cand.id) return;
  resolveMediaCached(cand.id).catch(() => {});
}

// 悬停保存菜单项时提前下载；点击时由 pinCtxPrefetch 接管，菜单关闭会取消未接管的预取
export function prefetchForCtx(ctx) {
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

export function pinCtxPrefetch(ctx) {
  const session = ctx && ctxPrefetch.get(ctx);
  if (!session) return;
  session.pinned = true;
  cleanupHoverSession(session);
  if (session.entry) session.entry.pinned = true;
}

export function cancelHoverPrefetches() {
  for (const session of Array.from(hoverPrefetchSessions)) {
    if (session.pinned) { cleanupHoverSession(session); continue; }
    session.aborted = true;
    cleanupHoverSession(session);
    if (session.entry && session.entry.status === 'running') abortDownloadEntry(session.entry);
  }
}
