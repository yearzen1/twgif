// 入口：注册任务执行器、设置菜单与菜单监听，并暴露测试钩子 window.__twgif
import {
  VIDEO_QUALITY_MODES,
  getCfg,
  getVideoQualityPref,
  setVideoQualityPref,
  isAutoCopyEnabled,
  isSaveFileEnabled,
  isImageSaveFileEnabled,
} from './config.js';
import {
  resolveMediaURL,
  resolveMediaInfo,
  getSignature,
  directVideoURL,
  formatEstimatedSize,
  pickVariantByPreference,
  clearResolveCache,
  resolveCacheSize,
} from './api/tweet-media.js';
import { directImageURL, isTweetImage } from './media/image-source.js';
import {
  imageBufferToPngBlob,
  copyImageToClipboard,
  gifClipboardHtml,
  copyGifToClipboard,
} from './output/clipboard.js';
import {
  prefetchResolveForCtx,
  prefetchForCtx,
  pinCtxPrefetch,
  cancelHoverPrefetches,
} from './net/prefetch.js';
import { clearDownloadCache, downloadEntryState, downloadCacheSize } from './net/download-cache.js';
import { videoToGif } from './media/video-frames.js';
import { quantize, makeMapper, GifWriter, lzwEncode } from './core/gif-encoder.js';
import { parseStatusLink, collectTweetTargets } from './media/tweet-target.js';
import { enhanceMenus, getLastCtx, initMenuListeners } from './ui/menu.js';
import {
  runGifJob,
  enqueueGifJob,
  runVideoJob,
  enqueueVideoJob,
  runImageJob,
  enqueueImageJob,
  MAX_JOBS,
  activeJobCount,
  queuedJobCount,
  registerJobRunners,
} from './jobs/queue.js';
import { startVideoSave, runVideoJobTask } from './jobs/video-job.js';
import { runGifJobTask } from './jobs/gif-job.js';
import { runImageJobTask } from './jobs/image-job.js';
import { showQualityPicker } from './ui/quality-picker.js';
import { toast } from './ui/toast.js';
import { registerSettingsMenu } from './settings-menu.js';

registerJobRunners({
  gif: runGifJobTask,
  video: runVideoJobTask,
  image: runImageJobTask,
});
initMenuListeners();
registerSettingsMenu();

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
    get cfg() { return getCfg(); },
    get lastCtx() { return getLastCtx(); },
  };
}
