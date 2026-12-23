# 网络请求、缓存与超限规则

## 解析接口 `tweet-result`

- 地址：`https://cdn.syndication.twimg.com/tweet-result`
- X 自 2026-12-19 起要求带由推文 ID 派生的动态签名参数 `getSignature(id)`。
- 请求头必须带 `Origin: https://platform.twitter.com`，否则返回 `403 {"error":"Forbidden."}`。
- Tampermonkey 需保持 `Allow HTTP headers to be modified by scripts: Yes`，否则 `Origin` 可能被拦截。
- 响应兼容普通 `mediaDetails[*].video_info` 与视频卡片 `card.binding_values.unified_card.string_value` 内的 `media_entities[*].video_info`。
- 解析缓存：TTL 5 分钟，最多 20 条，失败不缓存。

## 视频直链与变体

- GIF 推文优先从 DOM 读取 `video.twimg.com/tweet_video/<key>.mp4` 直链（`currentSrc/src/source`；`src` 为 `blob:` 时从 `poster` 的 `/tweet_video_thumb/<key>` 推导）。
- 普通视频推文的 `<video>` 通常是 MSE `blob:`，需要请求 `tweet-result` 解析。
- 只支持 `video/mp4` 变体；HLS（`application/x-mpegURL`）不参与保存。
- 画质面板/默认画质选择基于 `bitrate`、`width/height`、`duration_millis` 和 `sizeBytes` 估算。

## 保存视频路径

- 主路径：`GM_download` 直接写盘，不需要把视频读入脚本内存。
- `GM_download` 请求带 `Referer: https://x.com/`；失败后 350ms 去掉请求头重试一次。
- 直链失败时回退到接口解析；接口变体全部失败时重新解析一次并跳过已试过的 URL。
- 管理器不支持 `GM_download` 或落盘失败时，回退到内存下载路径；回退路径带 `ignoreSizeLimit: true`，不检查 `maxMB`。
- 视频保存不经过剪贴板，也不受 GIF/图片保存开关影响。

## GIF/内存下载路径

- 下载优先在页面上下文 `fetch`（`unsafeWindow.fetch`，可能命中浏览器已播放视频的缓存），失败回退 `GM_xmlhttpRequest`。
- `GM_xmlhttpRequest` 请求若返回可重试状态（403/429/5xx），350ms 后带 `Referer: https://x.com/` 重试一次。
- 页面 fetch 仅在 x.com / twitter.com 域名或测试显式提供 `window.__twgifPageFetch` 时启用。
- 支持 `AbortController` / 请求句柄中途中止。
- GIF 路径受 `maxMB` 约束：
  - 进度回调发现总长或已下载量超过 `maxMB` 立即 `abort()`，文案 `GIF 转码视频超过 XMB 限制`。
  - 页面 fetch 读到 `content-length` 超限时也会提前中止。
  - 下载完成与 GIF 任务取到字节后各再校验一次实际大小。
- 内存下载缓存：TTL 60 秒，最多 3 条，总量约 32MB。
- 同 URL 并发任务共用一次下载结果；GIF 与内存回退路径可复用缓存。
- 如果同一 URL 有进行中的预取而保存视频开始 `GM_download`，会先中止预取避免重复拉流。

## 预取

- 右键无 DOM 直链的视频推文：立即预解析 `tweet-result`（小 JSON）。
- 鼠标悬停 `保存 GIF 图片`：提前下载 mp4；点击时接管同一个进行中的请求，不重复发起接口/下载请求。
- 悬停 `保存视频`：不预取到内存。
- 关闭菜单未点击时尝试 `abort()` 未接管的预下载，不提示、不缓存。

## 权限与请求头

- 脚本声明 `@grant GM_xmlhttpRequest`、`@grant GM_download`、`@grant unsafeWindow` 等。
- `@connect` 包含 `cdn.syndication.twimg.com`、`video.twimg.com`、`pbs.twimg.com`。
- 图片下载同样优先页面 fetch，失败回退 `GM_xmlhttpRequest` + `Referer`。

## 相关文档

- 设计取舍与基准数据：[下载、预取与 403 回退的设计取舍](../explanation/networking.md)
- 超限排查：[保存失败或结果异常时怎么办](../how-to/troubleshoot.md)
- 配置上限：[设置项、默认值与存储键](settings-and-storage.md#gif-参数twgifconfig)
