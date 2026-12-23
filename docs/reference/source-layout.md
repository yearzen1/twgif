# 源码模块与开发工具

## 构建产物

`src/` 按职责拆分，构建时由 esbuild 打包成单个 IIFE，并拼上 `src/meta.txt` 的脚本头，输出根目录 `twgif.user.js`。构建命令见 [如何构建、发布与更新脚本（维护者）](../how-to/release.md#构建脚本)。

## 源码模块

| 路径 | 职责 |
|---|---|
| `src/meta.txt` | `==UserScript==` 头、许可证注释，`@version` 唯一来源；声明 `GM_xmlhttpRequest`、`GM_download` 等权限与 `@connect` |
| `src/main.js` | 入口：注册任务执行器与设置菜单、挂载菜单监听、暴露 `window.__twgif` 测试钩子 |
| `src/config.js` | GIF 参数、保存/复制开关、默认视频画质与持久化读写 |
| `src/settings-menu.js` | 脚本管理器里的 5 个设置菜单项 |
| `src/core/gif-encoder.js` | 中位切分量化、最近色映射、LZW、`GifWriter`（纯算法） |
| `src/core/async.js` | `sleep`、媒体事件等待、`seekTo`、`yieldToUI` |
| `src/api/tweet-media.js` | `tweet-result` 签名与解析、变体排序/画质估算、解析缓存、DOM 视频直链 |
| `src/net/gm.js` | `GM_xmlhttpRequest` 封装（普通请求与可中止底层请求） |
| `src/net/direct-download.js` | `GM_download` 直链落盘封装（保存视频主路径，不占脚本内存） |
| `src/net/download-cache.js` | 下载缓存、页面 fetch 优先、403 重试、GIF 超限提前中止、图片下载 |
| `src/net/prefetch.js` | 右键预解析、悬停预下载、点击接管与取消 |
| `src/media/tweet-target.js` | 推文/作者/引用推文定位 |
| `src/media/image-source.js` | 推文图片识别、原图直链与 MIME 处理 |
| `src/media/video-frames.js` | 视频逐帧取样并编码为 GIF |
| `src/output/save.js` | 串行触发文件下载 |
| `src/output/clipboard.js` | 剪贴板路线0（GIF 双格式）与图片原生 PNG 写入 |
| `src/ui/theme.js` | 菜单配色探测结果与明暗判断 |
| `src/ui/toast.js` | 底部进度卡与通知卡 |
| `src/ui/quality-picker.js` | 视频画质选择面板 |
| `src/ui/menu.js` | 右键菜单注入、新旧菜单 UI 适配、hover 探测、菜单观察器与事件监听 |
| `src/jobs/queue.js` | 任务队列、并发上限、失败收尾与调度 |
| `src/jobs/video-job.js` | 画质选择、`GM_download` 直链保存、内存下载回退、变体回退与重新解析 |
| `src/jobs/gif-job.js` | GIF 任务：取源视频 → 转 GIF → 保存/复制 |
| `src/jobs/image-job.js` | 图片任务：下载原图 → 保存/复制 |

## 开发工具

| 路径 | 用途 |
|---|---|
| `dev/bench.cjs` | GIF 转码性能基准，校验输出 SHA-256 |
| `dev/clipboard-test.cjs` | 剪贴板路线0与开关持久化单测 |
| `dev/download-bench.cjs` | 真实视频下载耗时基准（curl / Range 对比） |
| `dev/transfer-bench.cjs` | x.com origin 页面 fetch 下载链路 Benchmark |
| `dev/e2e.cjs` | 本地 harness 完整 GIF/菜单/toast/引用/并发流程测试 |
| `dev/video-test.cjs` | 保存视频测试（本地捏造 mp4） |
| `dev/ui-test.cjs` | 旧版/新版 X 菜单双 UI 适配测试 |
| `dev/prefetch-test.cjs` | 预取、缓存、403 回退、超限早停、画质面板测试 |
| `dev/e2e-x.cjs` | 真实 x.com 页面注入回归 |
| `dev/e2e-x-quote.cjs` | 真实 x.com 引用推文回归 |
| `dev/render-frames.cjs` | 导出首帧/中间帧 PNG |
| `dev/gif-info.cjs` | 极简 GIF 解析器，回读帧数、延迟、调色板和像素 |
| `dev/harness.html` | 本地模拟页（GIF/视频/图片夹具，记录 `window.__gmUrls`） |
| `dev/inspect-x.cjs` | 诊断 x.com 当前 DOM 结构 |

## 测试钩子 `window.__twgif`

仅在 `window.__TWGIF_TEST__` 为真时挂载，暴露解析/下载缓存、GIF 编码函数、任务入口、设置读取与 `cfg` 等，用于本地测试直接调用内部函数。完整列表见 `src/main.js`。

## 相关文档

- 运行方式与断言：[如何在本地运行测试与基准（维护者）](../how-to/run-tests.md)
- 架构与模块协作：[整体架构与工作流程](../explanation/architecture.md)
