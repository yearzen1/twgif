// 文件保存：串行触发浏览器下载，避免同一页面连续下载被 Chrome 拦截
import { sleep } from '../core/async.js';

let downloadChain = Promise.resolve();

export function saveBlob(blob, filename) {
  const run = downloadChain.then(async () => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(a.href);
      a.remove();
    }, 15000);
    await sleep(400);
  });
  downloadChain = run.catch(() => {});
  return run;
}
