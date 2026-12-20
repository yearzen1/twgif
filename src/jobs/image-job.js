// 图片任务：下载原图 → 按开关保存文件 / 写剪贴板
import { cleanAuthor } from '../media/tweet-target.js';
import { extensionForImageMime } from '../media/image-source.js';
import { ctxLiveImageURL } from '../net/prefetch.js';
import { downloadImage } from '../net/download-cache.js';
import { saveBlob } from '../output/save.js';
import { copyImageToClipboard } from '../output/clipboard.js';
import { isImageSaveFileEnabled, isAutoCopyEnabled } from '../config.js';

export async function runImageJobTask(job) {
  const { ctx, card } = job;
  const target = { id: ctx.id, author: cleanAuthor(ctx.author) };
  const imageURL = ctxLiveImageURL(ctx);
  if (!imageURL) throw new Error('未找到图片地址');
  card.set('正在下载图片…', 0);
  const downloaded = await downloadImage(imageURL, (loaded, total) => {
    card.set('正在下载图片…', total > 0 ? loaded / total * 100 : 'indeterminate');
  });
  const mime = downloaded.mime;
  const filename = target.author + '_' + target.id + '.' + extensionForImageMime(mime);
  const saved = isImageSaveFileEnabled();
  if (saved) await saveBlob(new Blob([downloaded.buffer], { type: mime }), filename);
  const copyEnabled = isAutoCopyEnabled();
  if (copyEnabled) card.set('正在处理图片…', 'indeterminate');
  const copyResult = copyEnabled ? await copyImageToClipboard(downloaded.buffer, mime, filename) : null;
  const copied = !!(copyResult && copyResult.ok);
  card.el.setAttribute('data-saved', saved ? 'saved' : 'skipped');
  card.el.setAttribute('data-clipboard', copyEnabled ? (copied ? 'copied' : 'failed') : 'off');
  card.el.setAttribute('data-clipboard-formats', copied ? copyResult.formats.join('+') : 'none');

  let doneText;
  let doneOk = true;
  if (copied) {
    doneText = saved ? '已保存 ' + filename + ' · 已复制' : '已复制 ' + filename;
  } else if (saved) {
    doneText = '已保存 ' + filename;
  } else if (copyEnabled) {
    doneText = '复制失败：' + filename + '（未保存文件）';
    doneOk = false;
    console.warn('[twgif] 图片剪贴板复制失败，且保存图片已关闭');
  } else {
    doneText = '已下载 ' + filename + '（保存与复制均已关闭）';
  }
  card.set(doneText, null);
  card.el.setAttribute('data-state', doneOk ? 'done' : 'failed');
  card.hideAfter(doneOk ? 3000 : 5000, true);
}
