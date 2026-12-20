// 视频解析/保存：画质选择、源 mp4 下载、变体回退与重新解析
import { resolveMediaCached, resolveMediaFresh, pickVariantByPreference } from '../api/tweet-media.js';
import { cleanAuthor } from '../media/tweet-target.js';
import { getCfg, getVideoQualityPref } from '../config.js';
import { ctxLiveVideoURL } from '../net/prefetch.js';
import { startDownloadEntry, subscribeDownload, isSizeLimitError, isRetryableDownloadError } from '../net/download-cache.js';
import { toast, hideNotice } from '../ui/toast.js';
import { showQualityPicker } from '../ui/quality-picker.js';
import { saveBlob } from '../output/save.js';
import { enqueueVideoJob } from './queue.js';

// 不在点击保存时直接入队视频任务：先解析候选，单画质直接下载，多画质弹面板
export async function resolveVideoCandidates(ctx) {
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

export async function startVideoSave(ctx) {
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
    if (getVideoQualityPref() === 'ask') {
      chosen = await showQualityPicker(details);
      if (!chosen) return;
    } else {
      chosen = pickVariantByPreference(details, getVideoQualityPref()) || details[0];
    }
  }
  const jobCtx = Object.assign({}, ctx, {
    id: target.id,
    author: target.author,
    videoURL: chosen.url,
  });
  enqueueVideoJob(jobCtx);
}

async function downloadVideo(card, url) {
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
}

// 取得源视频字节：DOM 直链优先，失败回退 tweet-result；403 重试、过期 URL 重新解析
export async function acquireVideoBuffer(ctx, card) {
  let videoBuffer = null;
  let target = { id: ctx.id, author: cleanAuthor(ctx.author) };
  let lastDlErr = null;

  // 点击时再读一次 DOM：右键瞬间引用卡片可能还在懒加载，src/poster 稍后才就绪
  const liveVideoURL = ctxLiveVideoURL(ctx);
  if (liveVideoURL) {
    // 有 DOM 直链时直接下载，复用悬停时已经预取/已完成的下载；省掉 tweet-result 接口
    try {
      videoBuffer = await downloadVideo(card, liveVideoURL);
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

    const variants = (mediaInfo.variants && mediaInfo.variants.length)
      ? mediaInfo.variants.slice()
      : [mediaInfo.url];
    for (let i = 0; i < variants.length && !videoBuffer; i++) {
      try {
        videoBuffer = await downloadVideo(card, variants[i]);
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
            videoBuffer = await downloadVideo(card, freshVariants[i]);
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

  return { videoBuffer, target };
}

// 保存视频：直接下载源 mp4，不转码、不写剪贴板（不受 GIF 保存/复制开关影响）
export async function runVideoJobTask(job) {
  const { ctx, card } = job;
  const { videoBuffer, target } = await acquireVideoBuffer(ctx, card);
  const videoBlob = new Blob([videoBuffer], { type: 'video/mp4' });
  const cfg = getCfg();
  if (videoBlob.size > cfg.maxMB * 1024 * 1024) {
    throw new Error('视频超过 ' + cfg.maxMB + 'MB 限制');
  }
  const filename = target.author + '_' + target.id + '.mp4';
  await saveBlob(videoBlob, filename);
  card.el.setAttribute('data-saved', 'saved');
  card.el.setAttribute('data-clipboard', 'off');
  card.el.setAttribute('data-clipboard-formats', 'none');
  card.set('已保存 ' + filename, null);
  card.el.setAttribute('data-state', 'done');
  card.hideAfter(3000, true);
}
