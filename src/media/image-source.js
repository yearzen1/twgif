// 推文图片识别与直链 / MIME 处理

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

export function isTweetImage(img) {
  return !!rawTweetImageURL(img);
}

// 默认取原图：把 URL 里的 name=small/large/medium 改为 name=orig，保留 format
export function directImageURL(img) {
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

export function normalizeImageMime(contentType, url) {
  const clean = String(contentType || '').split(';')[0].trim().toLowerCase();
  if (clean === 'image/jpg') return 'image/jpeg';
  if (/^image\/(png|jpeg|webp|gif)$/.test(clean)) return clean;
  return mimeFromImageURL(url);
}

export function extensionForImageMime(mime) {
  if (mime === 'image/png') return 'png';
  if (mime === 'image/webp') return 'webp';
  if (mime === 'image/gif') return 'gif';
  return 'jpg';
}
