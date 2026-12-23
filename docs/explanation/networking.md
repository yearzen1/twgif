# 下载、预取与 403 回退的设计取舍

本文解释网络路径为什么这样设计，以及做过的基准结论。精确参数与规则见 [网络请求、缓存与超限规则](../reference/networking.md)。

## 右键预解析 + 悬停预下载

无直链推文在右键时就发出 `tweet-result` 请求，悬停 `保存 GIF 图片` 时立即开始下载 mp4；点击时接管同一个请求，把解析与下载等待隐藏在菜单交互时间里。关闭菜单未点击会中止未接管请求。

`保存视频` 悬停不预取到内存：保存视频主路径是 `GM_download` 直接写盘，预取到内存既不能复用，又会浪费带宽和内存。

## 请求去重与缓存

- 解析结果缓存 5 分钟（最多 20 条，失败不缓存），解决重复右键与变体回退的重复接口请求。
- 下载结果缓存 60 秒（最多 3 条、约 32MB），同 URL 并发任务共用一次下载，GIF 与内存回退路径复用同一缓冲。
- 预取失败不缓存、不提示，点击时重新走完整回退，避免一次瞬时失败影响后续保存。

## 403 回退链

下载地址返回 403 时先带 `Referer: https://x.com/` 重试一次；仍失败则在 x.com 页面上下文 `fetch`（`video.twimg.com` 允许跨域，且可能命中页面已缓存视频）；再失败则按变体/重新解析回退。不同路径的优先级：

- GIF/内存下载：页面 fetch 优先，失败回退 `GM_xmlhttpRequest`，再按 403/429/5xx 走带 Referer 的重试。
- 保存视频：`GM_download` 带 Referer 写盘，失败后去头重试，再走变体/重新解析；仍失败才回退内存下载。

## 为什么页面 fetch 优先

在 x.com / twitter.com 页面下载 `video.twimg.com` 时，优先走页面上下文流式 `fetch`（`unsafeWindow.fetch`）：

- 走浏览器网络栈/连接复用；
- 可能命中页面已播放视频的浏览器缓存；
- 支持进度回调、`AbortController` 中止和 `maxMB` 超限早停；
- 失败（CORS/CSP/网络/4xx/5xx）自动回退 `GM_xmlhttpRequest`，不增加失败风险。

`transfer-bench.cjs` 快速实测结论（v0.9.6）：`x.com` origin 下页面 fetch 可正常返回 200（localhost origin 会被 `video.twimg.com` 403，因此 Benchmark 用 route 伪造 `https://x.com` 页面）；在 1 轮 / 10s 超时的快速测试中，页面 fetch 对 51KB/140KB/375KB 样本成功（约 1.7s/5.0s/7.6s），但测试代理抖动大、Range4 分片多次超时、headless 下浏览器缓存预热也未稳定命中，无法得出页面 fetch 冷请求稳定快于单连接的结论。保留页面 fetch 优先是因为在真实 x.com 页面里可命中已播放视频的浏览器缓存（ego 实测同一视频 Range 请求 3ms）。

## 为什么没启用 Range 并发分片

用 `node dev/download-bench.cjs --range` 对 26KB–11.2MB 的 8 个真实 `video.twimg.com` 样本实测，测试代理下 4 路 Range 并发并未优于单连接（代理抖动、连接建立耗时、部分分片超时），反而可能更慢，因此不默认启用；单连接下载仍是主路径。

## `tweet-result` 签名修复

2026-12-19 X 修改 `cdn.syndication.twimg.com/tweet-result`：现在必须带 ID 派生签名参数（`getSignature`）和 `Origin: https://platform.twitter.com`，旧的无签名请求全部 403；实测补上后返回 200（样本 JSON 2053 字节）。

Tampermonkey 需保持默认设置 `Allow HTTP headers to be modified by scripts: Yes`，否则 `Origin` 请求头可能被拦截而继续 403。

## 为什么保存视频拆出 `GM_download`

保存视频只需要把原始 mp4 落盘，不需要逐帧解码。原先和 GIF 共用内存下载路径，导致：

- 整段视频被读入 `ArrayBuffer`，大视频占用大量内存；
- 必须用 `maxMB` 拦截否则页面可能崩溃，但用户保存大视频的需求被硬性挡住。

改用 `GM_download` 交给浏览器下载管理器流式写盘，视频不进入脚本内存，因此保存视频不再受 GIF 体积上限约束。代价是依赖脚本管理器的下载权限；不支持或失败时回退内存下载，保证可用性。

## 相关文档

- 规则与参数：[网络请求、缓存与超限规则](../reference/networking.md)
- 超限与失败排查：[保存失败或结果异常时怎么办](../how-to/troubleshoot.md)
- 整体流程：[整体架构与工作流程](architecture.md)
