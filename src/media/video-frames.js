// 视频逐帧取样并编码为 GIF
import { waitEvent, seekTo, yieldToUI } from '../core/async.js';
import { quantize, makeMapper, GifWriter } from '../core/gif-encoder.js';
import { getCfg } from '../config.js';

export async function videoToGif(objectURL, onProgress, options) {
  const cooperative = !!(options && options.cooperative);
  const cfg = getCfg();
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;pointer-events:none;';
  video.src = objectURL;
  document.body.appendChild(video);

  try {
    await waitEvent(video, 'loadeddata', 20000, '视频解码失败');
    if (!isFinite(video.duration) || video.duration <= 0) throw new Error('读不到视频时长');

    const duration = Math.min(video.duration, cfg.maxSeconds);
    const fps = Math.max(2, Math.min(30, cfg.fps));
    const totalFrames = Math.max(1, Math.floor(duration * fps));

    let w = Math.max(80, Math.min(1080, cfg.width));
    w = Math.round(w / 2) * 2;
    const h = Math.max(2, Math.round(video.videoHeight * w / video.videoWidth));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });

    // 提前发起 seek，并挂空 catch：即使后续编码抛错也不会产生未处理的 rejection
    const startSeek = t => {
      const p = seekTo(video, t);
      p.catch(() => {});
      return p;
    };

    // 第一遍：抽样取色；每次取完像素就发起下一次 seek，与采样/回调/量化重叠
    let samples = [];
    const sampleCount = Math.min(totalFrames, 6);
    const sampleTime = i => (i + 0.5) * duration / sampleCount;
    let pendingSeek = startSeek(sampleTime(0));
    for (let i = 0; i < sampleCount; i++) {
      await pendingSeek;
      ctx.drawImage(video, 0, 0, w, h);
      const px = ctx.getImageData(0, 0, w, h).data;

      // 最后一次采样后直接预取编码首帧，让量化/建表耗时掩盖这次 seek
      pendingSeek = startSeek(i + 1 < sampleCount ? sampleTime(i + 1) : 0);

      for (let p = 0; p < px.length; p += 128) {
        samples.push([px[p], px[p + 1], px[p + 2]]);
      }
      onProgress('palette', i + 1, sampleCount);
    }

    if (samples.length > 15000) {
      const step = samples.length / 15000;
      const out = [];
      for (let i = 0; i < 15000; i++) out.push(samples[Math.floor(i * step)]);
      samples = out;
    }

    const palette = quantize(samples, 256);
    if (cooperative) await yieldToUI();
    const map = makeMapper(palette);
    const mapCache = map.cache;
    const mapRemap = map.remap;
    const writer = new GifWriter(w, h, palette);
    const delay = Math.max(2, Math.round(100 / fps));

    // 第二遍：逐帧编码；画完当前帧就 seek 下一帧，把 seek 延迟藏在映射/LZW 编码期间
    const frameSize = w * h;
    for (let i = 0; i < totalFrames; i++) {
      await pendingSeek;
      ctx.drawImage(video, 0, 0, w, h);
      const px = ctx.getImageData(0, 0, w, h).data;

      pendingSeek = i + 1 < totalFrames ? startSeek((i + 1) / fps) : null;

      // 内联最近色缓存查表，避免 600 万次函数调用
      const indices = new Uint8Array(frameSize);
      for (let p = 0, q = 0; q < frameSize; p += 4, q++) {
        const r = px[p], g = px[p + 1], b = px[p + 2];
        const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
        let idx = mapCache[key];
        if (idx < 0) {
          idx = mapRemap(r, g, b);
          mapCache[key] = idx;
        }
        indices[q] = idx;
      }
      writer.addFrame(indices, delay);
      onProgress('encode', i + 1, totalFrames);
      if (cooperative) await yieldToUI();
    }

    return writer.finish();
  } finally {
    video.removeAttribute('src');
    video.load();
    video.remove();
  }
}
