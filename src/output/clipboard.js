// 剪贴板（路线0：HTML data URL）：GIF 写 text/html + text/plain 双格式，图片优先写原生 image/png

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

export function gifClipboardHtml(gif, filename) {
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
export async function imageBufferToPngBlob(buffer, mime) {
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
export async function copyImageToClipboard(buffer, mime, filename) {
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
export async function copyGifToClipboard(gif, filename) {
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
