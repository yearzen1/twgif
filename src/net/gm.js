// GM_xmlhttpRequest 封装：简单请求 + 可中止/防重复 settle 的底层请求

export function gmRequest(opts) {
  return new Promise((resolve, reject) => {
    GM_xmlhttpRequest({
      timeout: 180000,
      ...opts,
      onload: resolve,
      onerror: () => reject(new Error('网络请求失败')),
      ontimeout: () => reject(new Error('请求超时')),
    });
  });
}

// 底层 GM 请求：保留 abort 句柄，并保证 abort 后迟到的回调不会重复 settle
export function rawGmRequest(opts) {
  let handle = null;
  let settled = false;
  let rejectFn = null;
  let abortReason = null;
  const promise = new Promise((resolve, reject) => {
    rejectFn = reject;
    const finishResolve = res => { if (settled) return; settled = true; resolve(res); };
    const finishReject = err => { if (settled) return; settled = true; reject(err); };
    try {
      const reqOpts = {
        timeout: 180000,
        ...opts,
        onload: res => finishResolve(res),
        onerror: () => finishReject(new Error('网络请求失败')),
        ontimeout: () => finishReject(new Error('请求超时')),
        onabort: () => finishReject(abortReason || new Error('已取消')),
      };
      if (opts.onprogress) {
        const userProgress = opts.onprogress;
        reqOpts.onprogress = e => { if (!settled) userProgress(e); };
      }
      handle = GM_xmlhttpRequest(reqOpts);
    } catch (err) {
      finishReject(err);
    }
  });
  return {
    promise,
    abort(reason) {
      abortReason = reason || new Error('已取消');
      if (settled) return;
      try {
        if (handle && typeof handle.abort === 'function') handle.abort();
      } catch (e) { /* ignore */ }
      if (!settled) {
        settled = true;
        rejectFn(abortReason);
      }
    },
  };
}
