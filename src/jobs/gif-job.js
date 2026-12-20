// GIF 任务：取源视频 → 逐帧转 GIF → 按开关保存文件 / 写剪贴板
import { getCfg, isSaveFileEnabled, isAutoCopyEnabled } from '../config.js';
import { videoToGif } from '../media/video-frames.js';
import { saveBlob } from '../output/save.js';
import { copyGifToClipboard } from '../output/clipboard.js';
import { acquireVideoBuffer } from './video-job.js';
import { activeJobCount } from './queue.js';

export async function runGifJobTask(job) {
  const { ctx, card } = job;
  let objectURL = null;
  try {
    const { videoBuffer, target } = await acquireVideoBuffer(ctx, card);
    const cfg = getCfg();
    const videoBlob = new Blob([videoBuffer], { type: 'video/mp4' });
    if (videoBlob.size > cfg.maxMB * 1024 * 1024) {
      throw new Error('视频超过 ' + cfg.maxMB + 'MB 限制');
    }

    objectURL = URL.createObjectURL(videoBlob);
    const gif = await videoToGif(objectURL, (stage, done, total) => {
      if (stage === 'palette') {
        card.set('正在取色…', done / total * 100);
      } else {
        card.set('正在生成 GIF…', done / total * 100);
      }
    }, { cooperative: activeJobCount() > 1 });

    const filename = target.author + '_' + target.id + '.gif';
    const saved = isSaveFileEnabled();
    if (saved) await saveBlob(new Blob([gif], { type: 'image/gif' }), filename);
    const copyEnabled = isAutoCopyEnabled();
    const copyResult = copyEnabled ? await copyGifToClipboard(gif, filename) : null;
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
  } finally {
    if (objectURL) URL.revokeObjectURL(objectURL);
  }
}
