// 直链保存：GM_download 交给浏览器下载管理器写盘，不把整段视频读进脚本内存

export function canDirectDownload() {
  return typeof GM_download === 'function';
}

export function isDirectDownloadUnavailable(err) {
  const code = String((err && err.code) || '');
  return code === 'not_enabled' || code === 'not_whitelisted' ||
    code === 'not_permitted' || code === 'not_supported';
}

function makeDirectDownloadError(info) {
  const code = String((info && info.error) || 'not_succeeded');
  const status = Number(info && info.status) || 0;
  const err = new Error('视频下载失败' + (status ? ' ' + status : ''));
  err.code = code;
  err.status = status;
  if (info && info.details) err.details = String(info.details);
  return err;
}

export function directDownload(url, filename, opts) {
  const options = opts || {};
  return new Promise((resolve, reject) => {
    let settled = false;
    const finishResolve = () => { if (settled) return; settled = true; resolve(); };
    const finishReject = err => { if (settled) return; settled = true; reject(err); };
    const req = {
      url,
      name: filename,
      saveAs: false,
      onprogress: e => {
        if (settled || !options.onProgress) return;
        const loaded = Number(e && e.loaded) || 0;
        const total = Number(e && e.total) || 0;
        try { options.onProgress(loaded, total); } catch (err) { /* ignore */ }
      },
      onload: finishResolve,
      onerror: info => finishReject(makeDirectDownloadError(info)),
      ontimeout: () => finishReject(new Error('视频下载超时')),
      onabort: () => finishReject(new Error('已取消')),
    };
    if (options.headers) req.headers = options.headers;
    try {
      const handle = GM_download(req);
      if (handle && typeof handle.then === 'function') {
        handle.then(finishResolve, err => {
          const wrapped = err instanceof Error ? err : new Error(String(err));
          finishReject(wrapped);
        });
      }
    } catch (err) {
      const wrapped = err instanceof Error ? err : new Error(String(err));
      if (!wrapped.code) wrapped.code = 'not_supported';
      finishReject(wrapped);
    }
  });
}
