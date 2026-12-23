# 如何在本地运行测试与基准（维护者）

`dev/` 下是验证脚本，需要 Node 22+、Edge 浏览器、`playwright-core`，并通过代理访问 X（默认 `http://127.0.0.1:10808`，可用环境变量 `TWGIF_TEST_PROXY` 覆盖）。

所有 dev 测试都加载根目录的 `twgif.user.js`，因此改完 `src/` 要先 `npm run build` 再跑测试。

## 1. 构建与语法检查

```powershell
# dev 测试读取根目录的构建产物，改过 src/ 后必须先构建
npm run check
```

## 2. 准备 playwright-core

```powershell
# 装到临时目录或 dev/node_modules
$env:NODE_PATH = "C:\path\to\node_modules"
```

## 3. 离线与本地 harness 测试

### 剪贴板路线0单测

```powershell
node dev/clipboard-test.cjs
```

校验内容：

- `navigator.clipboard.write` 写入同一 `ClipboardItem` 的 `text/html`（GIF data URL）+ `text/plain`（文件名）
- 小 GIF 与大 GIF（跨 `0x8000` 分块）base64 无损还原，两个 Blob 的 MIME 正确
- `navigator.clipboard.write` 被拒时回退 `GM_setClipboard(html)`，`formats=["html"]`
- 两者都失败只返回 `{ ok:false, formats:[] }`，不影响任务
- 默认自动复制开启、保存文件关闭；两个菜单开关各自持久化并弹窗提示，重载后生效

### 本地 harness 完整流程

```powershell
node dev/e2e.cjs
```

模拟 X 菜单 DOM + `GM_*` API，真实下载并转码；先断言默认不保存文件，再切换开启保存以跑原有下载用例，同时校验剪贴板双格式、HTML 内嵌 GIF 与下载文件逐字节一致、toast 带「· 已复制」。

校验内容：

- 默认保存关闭；切换后开启保存，toast/状态带 `data-saved=saved`
- 右键 GIF 视频 → 菜单 3 项（复制 GIF 地址 / 保存 GIF 图片 / 保存视频）
- 注入项（保存 GIF 图片 + 保存视频）与原生项计算样式逐项一致、hover 高亮一致
- Escape 关菜单；重新右键不重复注入
- toast 解析不定进度动画、42%/100% 填充比例、完成后隐藏、深色主题换色
- 完整任务（API 路径）：记录各阶段进度条（解析不定→下载 0..100→取色→编码），校验填充比例=百分比、单调递增；下载 `out.gif`
- 截图 `dev/toast-analyze.png`、`toast-download.png`、`toast-job.png`、`toast-dark.png`
- `directVideoURL` 单测（mp4 src / query / `<source>` / poster 推导 / null）
- 直链任务：GM 只请求一次视频 URL，无「正在解析」，产出与 API 路径相同的 GIF
- 直链 404 回退：依次请求 badURL → tweet-result → 真实 mp4，显示解析进度条并成功
- 右键纯文字不注入；最终校验 GIF89a / 480x480 / 27 帧
- 引用卡片场景：右键卡片内 GIF 解析为被引用推文 ID（而非外层回复），文件名/候选回退均正确
- 并发场景：同时提交 3 个任务 → 2 个 running + 1 个 queued，峰值并发 = 2，3 个 GIF 都下载成功且与主推文 GIF 字节一致，结束后无活动/排队任务

### 保存视频测试

```powershell
node dev/video-test.cjs
```

本地捏造 mp4，不依赖外网。校验内容：

- 普通视频菜单（复制视频地址 / 复制当前时间的链接）：在「复制视频地址」后注入保存视频，无额外 SVG、样式/hover 一致
- 原生文案无法识别时兜底克隆第一个原生项；重开不重复注入
- 普通视频保存：tweet-result 选最高码率 mp4 → 下载 `作者_ID.mp4`，字节与源 mp4 一致，不转码、不写剪贴板、不受保存开关影响
- GIF 推文菜单 3 项；保存视频走 DOM 直链，只请求一次视频 URL，下载 `.mp4`
- 仅 HLS 变体 → 保存失败提示且不产生下载
- 保存视频不受 `maxMB` 限制：`GM_download` 直链落盘只调一次 `GM_download`、不走 `GM_xmlhttpRequest`；无 `GM_download` 时回退内存下载仍成功

### 双 UI 适配测试

```powershell
node dev/ui-test.cjs
```

校验内容：

- 旧版（30px/13px/带图标/`data-highlighted`）与新版（44px/15px/无图标/React 切换 class hover）
- GIF 菜单 / 普通视频菜单 × 保存 GIF 图片 / 保存视频
- 顺序、样式、图标规则（旧版替换下载箭头、新版不加 SVG）、hover 背景（含新版深色主题）与原生一致
- 点击两个注入项分别正确入队 GIF 任务（写剪贴板）与视频任务（下载 mp4、不写剪贴板）

### 预取 / 缓存 / 403 回退 / 超限早停

```powershell
node dev/prefetch-test.cjs
```

本地 mock，离线。校验内容：

- 右键即预解析 tweet-result（带 `getSignature` 参数 + Origin 头，含固定值断言），点击复用缓存不重复请求
- 普通视频弹出画质面板：最高画质置顶、显示分辨率/码率/预计体积，取消不建任务，选低画质下载对应变体
- 缺少时长显示「体积未知」；单变体/GIF 直链不弹画质面板直接下载
- 默认视频画质：非法值回退 `ask`；`best`/`480p` 直接下载对应变体且不弹窗；选档优先级断言
- 悬停保存项立即预下载，点击接管同一请求（只下载一次）
- 未点击关闭菜单（Escape）中止预下载、不建任务、不弹提示、不留缓存
- 页面 fetch 优先成功（不发 GM 下载）；页面 fetch 403 → GM → 带 Referer 重试成功；预取失败不缓存，点击重新下载成功
- 下载缓存复用（第二次 0 请求）、并发同 URL 只下载一次、LRU 上限 3 条
- GIF 任务进度超过 `maxMB` 立即 abort；解析失败不缓存并在点击时重试
- `unified_card` 视频卡片（`mediaDetails` 为空、变体在 `card.binding_values.unified_card`）解析与画质面板

## 4. 基准测试

### 转码耗时基准

```powershell
node dev/bench.cjs
```

同一视频预热后跑 3 次，校验 SHA-256 与 v0.3.0 一致；打印 API/下载一次性准备耗时、每次 total / 取色采样 / 量化+首帧 / 其余帧编码。当前中位约 350ms（旧版约 700ms）。数据与解释见 [GIF 编码性能与并发取舍](../explanation/performance.md)。

### 真实视频下载耗时基准

```powershell
node dev/download-bench.cjs           # curl 单连接基线
node dev/download-bench.cjs --range   # 额外对比 4 路 Range 并发
```

样本覆盖 8 个公开 `video.twimg.com` 文件：GIF 26KB–140KB、视频 375KB–11.2MB。

### 浏览器下载链路 Benchmark

```powershell
NODE_PATH=<含 playwright-core 的 node_modules> node dev/transfer-bench.cjs
```

页面 fetch 走 x.com origin（localhost origin 会被 `video.twimg.com` 403）；输出各策略中位耗时、吞吐 MB/s 与成功次数。可设 `TWGIF_BENCH_ROUNDS` / `TWGIF_BENCH_TIMEOUT`。

## 5. 真实 x.com 页面回归

```powershell
node dev/e2e-x.cjs "https://x.com/tctm52/status/2133203457381384649"
```

校验内容：

- 真实原生菜单 class/计算样式/hover 与注入项（保存 GIF 图片 + 保存视频）完全一致
- 真实 X 原生项无图标时，注入项也不额外加图标
- 保存菜单截图 `dev/menu.png`
- 校验 `lastCtx.videoURL` 拿到 DOM 直链，点击后 GM 只请求 `video.twimg.com`（跳过 API）
- 30ms 采样记录 toast 各阶段：下载 determinate 进度条、取色/编码 determinate 进度条；截图 `dev/toast-real.png`；日志打印点击 → 下载事件耗时（约 2.1s）
- 下载 `out-x.gif`（与 harness 的 `out.gif` SHA-256 一致）
- 再右键回复里的 GIF，下载 `shenmouOkx_2133419896012931073.gif`

### 引用推文回归

```powershell
node dev/e2e-x-quote.cjs "https://x.com/vonzoxo/status/2133252463612571692"
```

X 的回复流会随时变化，脚本会动态查找引用卡片内的 GIF；若该回复已删除/被折叠则会报错提示。校验右键引用卡片里的 GIF 解析为被引用推文 ID 而非外层回复，接口用被引用推文 ID 返回同一 mp4，下载文件名为 `被引用作者_被引用推文ID.gif`。

## 6. 导出画面帧

```powershell
node dev/render-frames.cjs
```

产出 `dev/frame0.png`、`dev/frame-mid.png`，用于肉眼确认画面。

## 其他开发工具

- `dev/gif-info.cjs`：独立的极简 GIF 解析器，用来回读帧数、延迟、调色板和像素。
- `dev/harness.html`：本地模拟页，包含 GIF/视频/图片夹具，记录 `window.__gmUrls` 供验证直链路径。
- `dev/inspect-x.cjs`：诊断 x.com 当前 DOM 结构。

工具职责一览见 [源码模块与开发工具](../reference/source-layout.md)。
