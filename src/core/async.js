// 通用异步 / 媒体元素等待工具

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function waitEvent(el, name, timeout, errName) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { cleanup(); reject(new Error(name + ' 超时')); }, timeout || 15000);
    function on() { cleanup(); resolve(); }
    function onErr() { cleanup(); reject(new Error(errName || '媒体元素报错')); }
    function cleanup() {
      el.removeEventListener(name, on);
      if (errName) el.removeEventListener('error', onErr);
      clearTimeout(timer);
    }
    el.addEventListener(name, on);
    if (errName) el.addEventListener('error', onErr);
  });
}

export function seekTo(video, t) {
  const target = Math.max(0, Math.min(t, video.duration - 0.001));
  if (Math.abs(video.currentTime - target) < 0.0005) return Promise.resolve();

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { cleanup(); reject(new Error('跳帧超时')); }, 5000);
    function on() { cleanup(); resolve(); }
    function cleanup() { video.removeEventListener('seeked', on); clearTimeout(timer); }
    video.addEventListener('seeked', on);
    try { video.currentTime = target; } catch (e) { cleanup(); reject(e); }
  });
}

// 多任务同时编码时让出事件循环，让另一个任务的 seeked 事件能派发；
// 单任务不 yield，保持基准耗时与输出不变。
export function yieldToUI() {
  if (typeof scheduler !== 'undefined' && scheduler && typeof scheduler.yield === 'function') {
    return scheduler.yield();
  }
  return new Promise(resolve => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => { ch.port1.close(); resolve(); };
    ch.port2.postMessage(0);
  });
}
