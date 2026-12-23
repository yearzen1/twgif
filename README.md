# twgif — X 推文 GIF / 视频右键保存油猴脚本

在 X（x.com / twitter.com）里右键推文中的图片/GIF/视频，菜单里会多出 **保存图片**、**保存 GIF 图片**（GIF 推文）和 **保存视频**：图片默认把原图以原生 `image/png` + 文件名写入剪贴板（不下载文件）；GIF 在浏览器内转成真正的 `.gif`，默认直接写入剪贴板（不下载文件）；视频把原始 `.mp4` 直接下载到本地。

分发产物是单文件、运行时零外部依赖：GIF 编码器（中位切分调色板 + LZW）内联在脚本里，不需要 ffmpeg、不需要 ffmpeg.wasm、不需要本地服务。源码按模块拆分在 `src/`，由 `npm run build` 合并生成根目录的 `twgif.user.js`（见下节「源码结构与构建」）。

采用 [MIT License](LICENSE)（Copyright © 2026 yearzen1）。

## 安装

1. 浏览器安装 Tampermonkey 或 Violentmonkey。
2. 打开 Greasy Fork 脚本页，点「安装此脚本」：
   <https://greasyfork.org/zh-CN/scripts/611799>
   - 之后脚本会自动更新：每次发布新版本只需升 `@version` 并 push 到 GitHub，Greasy Fork 会同步，脚本管理器自动检查更新。
   - **手动粘贴 `twgif.user.js` 安装的旧副本不会自动更新**，请从 Greasy Fork 安装链接重装一次。
3. 打开带图片/GIF/视频的公开推文，**右键图片或视频画面**：图片推文点 `保存图片`，GIF 推文可点 `保存 GIF 图片` 或 `保存视频`，普通视频推文可点 `保存视频`。

### 发布与自动更新（维护者）

- 源码仓库：<https://github.com/yearzen1/twgif>，raw 地址：
  `https://raw.githubusercontent.com/yearzen1/twgif/main/twgif.user.js`
- Greasy Fork 脚本通过「从 URL 导入」绑定上述 raw 地址，同步方式为自动；仓库已配置 GitHub Webhook（push 事件），push 后 Greasy Fork 立即同步，并自动转为 Webhook 同步方式。
- `twgif.user.js` 是**构建产物**，不要直接手改；修改 `src/` 里的源码后运行 `npm run build`，把 `src/` 和重新生成的 `twgif.user.js` 一起提交。
- 发版流程：在 `src/meta.txt` 里把 `// @version` 调高（如 `0.9.1` → `0.9.2`）→ `npm run build` → 提交 `src/` 与 `twgif.user.js` 并 `git push` → Greasy Fork 拉取新版本 → 用户端脚本管理器检测到更高版本后自动更新。
- 只改代码不升 `@version` 时，Greasy Fork 会同步代码，但脚本管理器不会提示用户更新。

### 源码结构与构建（维护者）

`src/` 按职责拆分，构建时由 esbuild 打包成单个 IIFE 并拼上 `src/meta.txt` 的脚本头：

| 路径 | 职责 |
|---|---|
| `src/meta.txt` | `==UserScript==` 头、许可证注释，`@version` 唯一来源 |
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

```powershell
npm install        # 仅首次：安装构建期依赖 esbuild（运行时仍零依赖）
npm run build      # 生成根目录 twgif.user.js
npm run check      # 构建并做 node --check 语法检查
```

## 使用

- 右键 **推文图片** → 菜单出现原生 `复制图片地址` + 注入的 `保存图片`（`data-twgif-menu="image"`）；不会注入 GIF/视频项。
- 右键 **GIF 推文** → 菜单出现三项：原生 `复制 GIF 地址` + 注入的 `保存 GIF 图片`（`data-twgif-menu="1"`）+ 注入的 `保存视频`（`data-twgif-menu="video"`）。
- 右键 **普通视频推文** → 菜单出现原生 `复制视频地址` 等项，并在 `复制视频地址` 后注入 `保存视频`；不会注入 `保存 GIF 图片`。
- 点击 `保存 GIF 图片` 后 X 菜单自动收起，页面底部居中显示带进度条的提示卡片：
  `正在解析…`（不定进度条）→ `正在下载视频… 42%`（真实下载百分比）→ `正在取色… 67%` → `正在生成 GIF… 74%` → 完成后隐藏进度条并显示结果；失败会显示原因。
- 点击 `保存视频` 后显示解析/下载进度（`正在解析…` → `正在下载视频… 42%`），**通过 `GM_download` 直接流式落盘为 `<作者>_<推文ID>.mp4`**，不经过脚本内存、不受 `maxMB` 体积上限限制，不转码、不写剪贴板，也不受 GIF/图片的保存/复制开关影响；脚本管理器不支持 `GM_download` 或落盘失败时回退到内存下载（同样不限体积）。完成 toast 为 `已保存 <文件名>.mp4`，任务卡带 `data-job-type="video"`、`data-state="done"`，失败为 `保存失败：<原因>`。
- 点击 `保存图片` 后自动收起菜单，按 `name=orig` 下载推文原图，任务卡依次显示 `正在下载图片…` → `正在处理图片…` → `已复制 <作者>_<推文ID>.<扩展名>`（默认）。默认**只写入剪贴板、不保存本地文件**，任务卡带 `data-job-type="image"`、`data-saved="skipped"`、`data-clipboard-formats="png+text"`。jpg/webp 会转成 PNG 写入原生 `image/png` 剪贴板；原生写入失败时回退 HTML data URL（`formats="html"`）。
- 脚本菜单 → `切换保存图片文件`（默认关闭，独立于 GIF 保存开关，存 `GM_setValue('twgif.imageSave', { enabled })`）：开启后额外保存原图到浏览器下载目录，文件名 `<作者>_<推文ID>.<扩展名>`；`切换自动复制到剪贴板` 同时控制图片与 GIF 的复制。
- **画质选择（v0.9.4）**：普通视频推文点 `保存视频` 后若解析出多个 `video/mp4` 变体，会弹出居中的画质面板：最高画质置顶并标记，每项显示 `分辨率 · 码率 · 预计约 X MB / 体积未知`（按 `bitrate × duration_millis` 估算，并非真实文件大小），支持点击遮罩/取消按钮/Esc 关闭；GIF 推文或只有单一变体时不弹窗直接下载。预取仍会提前下载最高画质，选择最高画质可命中缓存，选择其他档位则下载对应变体。
- **默认视频画质（v0.9.5）**：脚本菜单 → `设置默认视频画质` 可选 `每次询问`（默认，弹窗）/ `最高画质` / `1080p` / `720p` / `480p` / `最低画质`，持久化到 `GM_setValue('twgif.videoQuality')`。设置固定档位后普通视频点 `保存视频` 不再弹窗，直接按默认档位下载；分辨率档选择「不高于该档的最高码率变体」（如选 720p 优先 720p，否则选更低档，若全部高于目标则退回最低码率）。
- **视频卡片解析（v0.9.5）**：部分带外链卡片的视频推文（`tweet-result` 返回 `card.binding_values.unified_card`、`mediaDetails` 为空）现在会从 `unified_card.string_value` 的 `media_entities[*].video_info` 提取 `video/mp4` 变体，与普通视频一样参与画质选择、预取和保存，修复这类推文点 `保存视频` 提示 `这条推文没有视频/GIF`。
- **预取与缓存（v0.9.2）**：右键视频时若拿不到 DOM 直链（普通视频推文），后台立即预解析 `tweet-result`（小 JSON）；鼠标移到 `保存 GIF 图片` 上时提前下载 mp4，点击后直接接管同一个进行中的请求，不重复发起接口/下载请求；`保存视频` 悬停不预取到内存，点击后走 `GM_download` 直链落盘。同一 URL 的下载结果保留 60 秒（最多 3 条、总计约 32MB），GIF 转码和内存下载回退可直接复用；保存视频点击时若命中同 URL 的进行中预取会先中止它，再走 `GM_download` 落盘避免重复拉流；未点击就关闭菜单（Esc、点空白、选原生项、滚动）会中止未接管的悬停预下载，不弹提示也不缓存。
- **403 处理**：下载地址返回 403 时先带 `Referer: https://x.com/` 重试一次；仍失败则在 x.com 页面上下文 `fetch`（`video.twimg.com` 允许跨域，且可能命中页面已缓存视频）；再失败则按变体/重新解析回退。预取阶段失败静默丢弃、不缓存，点击保存时会重新尝试。GIF 转码路径下载进度一旦超过 `maxMB` 会立即 abort 并提示 `GIF 转码视频超过 XMB 限制`，不再等完整文件下完；保存视频走 `GM_download` 落盘，不受该上限约束。
- **`tweet-result` 签名（v0.9.3）**：2026-12-19 起 X 要求 `cdn.syndication.twimg.com/tweet-result` 附带由推文 ID 派生的动态签名参数和 `Origin: https://platform.twitter.com`，否则一律返回 `403 {"error":"Forbidden."}`。脚本现在按 react-tweet PR #229 的 `getSignature(id)` 生成参数并附带该请求头，修复普通视频「保存视频」的 `推文接口返回 403`。
- 默认只进剪贴板、**不保存文件**：完成后显示 `已复制 <作者>_<推文ID>.gif`，任务卡带 `data-saved="skipped"`。
- 支持最多 **2 个任务同时生成**，第 3 个起进入队列并显示 `排队中 · 前面还有 N 个任务`（队列上限 10）；每个任务一张独立卡片，在底部自下而上堆叠，完成后淡出移除。
- 脚本菜单 → `切换保存 GIF 文件`（默认关闭）：开启后额外保存到浏览器默认下载目录，命名 `<作者>_<推文ID>.gif`；多个任务完成时下载会间隔 400ms 依次触发。
- 生成完成后默认把 GIF 以 `text/html` + `text/plain`（文件名）双格式写入剪贴板（见下节）；脚本菜单 → `切换自动复制到剪贴板` 可开关。

完成后 toast 与任务卡状态：

| 保存文件 | 自动复制 | 结果 | toast | `data-saved` / `data-clipboard` / `data-state` |
|---|---|---|---|---|
| 关 | 开 | 只进剪贴板 | `已复制 <文件名>` | `skipped` / `copied` / `done` |
| 开 | 开 | 下载 + 进剪贴板 | `已保存 <文件名> · 已复制` | `saved` / `copied` / `done` |
| 开 | 关（或复制失败） | 只下载 | `已保存 <文件名>` | `saved` / `off` 或 `failed` / `done` |
| 关 | 开 | 剪贴板写入失败 | `复制失败：<文件名>（未保存文件）` | `skipped` / `failed` / `failed` |
| 关 | 关 | 两者都不做 | `已生成 <文件名>（保存与复制均已关闭）` | `skipped` / `off` / `done` |
- 脚本菜单 → `设置 GIF 参数`，可改：
  - 宽度：默认 `480` px（建议 320–720）
  - 帧率：默认 `12` fps（建议 8–20）
  - 最长秒数：默认 `10` s
  - GIF 转码视频体积上限：默认 `80` MB（上限 500 MB，仅约束生成 GIF 时读入内存的视频；`保存视频` 不受此限制）

## 自动复制到剪贴板

### 保存图片：原生 `image/png`

图片任务下载完成后，脚本用一个 `ClipboardItem` 写入 `image/png` + `text/plain`（文件名）：

- jpg/webp 等非 PNG 图片会先用 canvas 转成 PNG；成功后任务卡带 `data-clipboard-formats="png+text"`，微信、聊天软件和文档可直接粘贴静态图片。
- 若 `navigator.clipboard.write` 不可用、被拒或转 PNG 失败，回退到 GIF 同款 HTML data URL 路线：`GM_setClipboard('<img src="data:image/...;base64,...">', 'html')`，任务卡带 `data-clipboard-formats="html"`。
- PNG 转换只影响剪贴板内容；开启保存图片文件时下载的仍是原始图片字节（保留原格式与扩展名）。

### GIF：路线0

GIF 生成完成后，脚本用 `navigator.clipboard.write()` 一次写入两种格式的同一个 `ClipboardItem`（不依赖是否保存文件）：

| MIME | 内容 | 能粘到哪 |
|---|---|---|
| `text/html` | `<img src="data:image/gif;base64,<完整 GIF 的 base64>" alt="<作者>_<推文ID>.gif">` | 微信 4.x 实测可识别并作为**会动的 GIF** 预览、发送 |
| `text/plain` | 文件名 `<作者>_<推文ID>.gif` | 记事本、搜索框、终端、代码编辑器等只读纯文本的应用 |

- **双格式成功**：任务卡带 `data-clipboard="copied"` 和 `data-clipboard-formats="html+text"`；保存关闭时 toast 为 `已复制 <文件名>`，保存开启时为 `已保存 <文件名> · 已复制`。
- **回退**：Chromium 对活动标签页默认放行 `clipboard-write`，生成完成后通常无需用户手势；若 `navigator.clipboard.write` 被拒（例如生成期间切走了标签页）或不可用，则回退到 `GM_setClipboard(html, 'html')` 只写 HTML，toast 仍按保存开关显示 `已复制 <文件名>` / `已保存 <文件名> · 已复制`，但 `data-clipboard-formats="html"`（此时没有纯文本回退）。
- **全部失败**：保存开启时退回 `已保存 <文件名>`（`data-clipboard="failed"`、`data-clipboard-formats="none"`），任务仍算成功；保存关闭时因为什么都没拿到，toast 显示 `复制失败：<文件名>（未保存文件）` 且 `data-state="failed"`。关闭复制的开关时 `data-clipboard="off"`、不调用剪贴板。
- 复制开关存在 `GM_setValue('twgif.copy', { enabled })`，默认开启；保存开关存在 `GM_setValue('twgif.save', { enabled })`，默认关闭（`{ enabled: false }` 需要显式切换后才写入）。切换后弹窗提示 `已开启` / `已关闭`。
- 多任务并发时剪贴板里保留**最后完成**的那个 GIF；开启保存时下载文件与旧版逐字节一致，不改变 GIF 编码。

**为什么以前只能粘到微信、看不到纯文本**：旧版只用 `GM_setClipboard(html, 'html')`，它只写入单一的 `CF_HTML`，没有 `CF_UNICODETEXT`。微信恰好会解析 HTML 里的 data URL，所以能动；记事本 / 搜索框只读 `text/plain`，拿不到内容就粘不出来。

**为什么仍叫路线0**：纯 Web / 纯油猴不能把 `image/gif` 或文件列表（`CF_HDROP`）写进系统剪贴板，这条路线是把整个 GIF 藏进 HTML 的 data URL，**能否保留动画完全取决于粘贴方是否解析 HTML 里的 data URL**：

- 本机微信 4.x 已实测能解析 `<img src="data:image/gif;base64,...">` 并保留动画（2026-12，加入纯文本回退前）；其他不支持 data URL 的软件（如部分聊天工具）依然看不到动图，需要本地助手写 `CF_HDROP` + 首帧位图（`CF_DIB`，可选再加 data URL HTML）。
- 微信在 Windows 上同时看到 `CF_HTML` 和 `CF_TEXT` 时优先读 `CF_HTML`；如果某个版本改为粘出文件名文本而不是动图，请反馈。
- 写剪贴板时会额外构造一份约 1.33 倍 GIF 体积的 base64 字符串，几 MB 的 GIF 内存开销可忽略。

## 与 X 原生菜单的 UI 对齐

脚本不自己画菜单，而是找到当前可见的 `[role="menu"]` 里的原生 `[role="menuitem"]`，**克隆整个节点**后插到它后面：

- **图片菜单**：锚点文字匹配 `复制图片地址` / `Copy image address`（兼容地址/链接写法）；只插入 `保存图片`（紧跟锚点之后；文案不识别时兜底第一个原生项）。
- **GIF 菜单**：锚点文字匹配 `复制 GIF 地址` / `Copy GIF address`（兼容地址/链接写法）；插入顺序为 原生 → `保存 GIF 图片` → `保存视频`。
- **普通视频菜单**：锚点文字匹配 `复制视频地址` / `Copy video address`；只插入 `保存视频`（紧跟锚点之后，位于 `复制当前时间的链接`、`发布视频` 之前）。
- **兜底**：如果右键视频弹出的可见菜单里没有上述文案（X 改版/其他语言），克隆第一个原生 `menuitem` 并在其后注入 `保存视频`；图片菜单同样兜底克隆第一个原生项。
- **同时适配新旧两代 X 菜单 UI**（`保存图片`、`保存 GIF 图片` 与 `保存视频` 共用同一套克隆逻辑）：

  | | 旧版紧凑菜单 | 新版菜单（2026-12 真实 x.com） |
  |---|---|---|
  | 尺寸 | 高约 `30px`、字号 `13px`、圆角 `21.6px` | 高 `44px`、字号 `15px` |
  | 结构 | 每项独立 wrapper，`span.ic` + `div.lbl` | 兄弟节点平铺，`div > div[dir=ltr] > span` |
  | 图标 | 原生项带 `<svg>` → 原位替换为同规格 `viewBox="0 0 24 24"` 下载箭头 | 原生项无图标 → 注入项保持纯文字，不额外加图标 |
  | hover | 手动补 `data-highlighted`，命中原生 `[data-highlighted]` 高亮 CSS | 原生 hover 由 React 切换 class 加背景（不设 `data-highlighted`）；脚本在克隆完成后对原生锚点做一次合成 `mouseover` 探测，等背景过渡稳定后记录**实际计算出的 hover 背景色**，内联到两个注入项上；每次右键重新探测，明暗主题都跟随 |

- 文字替换取最深层匹配节点（兼容 `div.lbl` 与 `div > span`）；插入统一用 `insertAdjacentElement('afterend', ...)`，不依赖 wrapper 结构。
- 删除克隆来的 `id`，GIF 项加 `data-twgif-menu="1"`，视频项加 `data-twgif-menu="video"`；两个注入项在 hover 时仍保留 `data-highlighted` 标记。
- 底部进度 toast 的颜色取自当前 X 菜单的计算样式（浅色主题白底黑字、深色主题跟随菜单深色底）。

## 进度条 toast

底部居中的 `#twgif-toasts` 容器（`flex-direction:column`，锚定底部居中，`pointer-events:none`）里纵向堆叠多张 16px 圆角卡片，颜色跟随 X 菜单（`bg` / `fg` / `border`）。每张卡片结构相同：左侧阶段文案、右侧等宽百分比、下方 4px 圆角轨道 + X 蓝 `#1d9bf0` 填充。

- 任务卡带 `data-twgif-job="<序号>"` 和 `data-state="queued|running|done|failed"`，每个任务独立一张，完成后 3s（失败 5s）淡出并从 DOM 移除。
- 单例通知卡保留 `id="twgif-toast"`，用于 `未找到推文信息`、`任务队列已满` 等一次性提示，行为与旧版一致。

| 阶段 | 进度条 |
|---|---|
| `正在解析…` | 不定进度：`fill.animate()` 让 35% 宽的蓝色段在轨道里循环滑动（接口请求没有可测量的百分比） |
| `正在下载视频…` | 确定性进度：接入 `GM_xmlhttpRequest` 的 `onprogress`，`loaded / total` 实时更新宽度与右侧百分比；拿不到 `total` 时回退为不定进度 |
| `正在取色…` | 确定性进度：抽样帧数 / 总抽样帧数 |
| `正在生成 GIF…` | 确定性进度：已编码帧数 / 总帧数 |
| `已复制…` / `已保存…` / `生成失败…` / `保存失败…` | 隐藏进度条，只显示文字（成功 3s / 失败 5s 后淡出） |

- 填充宽度不设 CSS 过渡，实时等于百分比，数字与进度条始终一致。
- 深色主题按菜单背景亮度自动切换轨道色（浅色 `rgba(15,20,25,.1)`、深色 `rgba(255,255,255,.18)`）。
- 不注入 `<style>`，不定进度用 Web Animations API，避免 x.com CSP 影响。
- 轨道带 `role="progressbar"`、`aria-valuemin/max`，确定性进度带 `aria-valuenow`；每张卡片带 `data-mode="indeterminate|determinate|hidden"` 便于测试。

## 工作原理

1. `document` 捕获阶段监听 `contextmenu`：用 `document.elementsFromPoint` 找光标下的 `<video>` 或推文媒体图片 `<img>`（`pbs.twimg.com/media/*`，排除头像/emoji；上层常有暂停/遮罩按钮，不能只看 `e.target`）。
2. 沿媒体元素的祖先由近到远收集候选推文：优先取包裹媒体的 `a[href*="/status/"]`，再取各层祖先里的状态链接（引用推文卡片内即被引用推文自身的链接，不依赖操作栏 `[role="group"]`），最后回退解析 `location.pathname`。第一个候选作为主推文，其余保留为接口解析的回退候选。
3. `MutationObserver` + 短延时重试扫描可见菜单：识别原生“复制图片地址”/“复制 GIF 地址”/“复制视频地址”（中英文）并分别注入 `保存图片` / `保存 GIF 图片` / `保存视频`；文案无法识别时兜底克隆第一个原生项注入 `保存视频`（图片菜单同样兜底）。DOM 观察只在右键菜单会话期间启用：菜单关闭（Escape / 点菜单外 / 滚动 / 点击注入项 / 菜单被移除）或 3 秒内未出现菜单即 `disconnect()`，不再在一次右键后永久每 60ms 扫描菜单。
4. 点击注入项：先接管（pin）悬停预取，避免随菜单收起被取消；再收起 X 菜单（派发 `Escape`），优先在点击时重新读取 DOM 直链（`currentSrc/src/source`，X 的动画 GIF 就是 `https://video.twimg.com/tweet_video/<key>.mp4`；若 `src` 是 `blob:` 则从 `poster` 的 `/tweet_video_thumb/<key>` 推导），复用预取/缓存中的 mp4 下载（`GM_xmlhttpRequest`，带进度；未命中缓存才真正发请求）。直链不存在或下载失败时，回退到按候选 ID 由近到远请求 `cdn.syndication.twimg.com/tweet-result` 并挑最高码率的 `video/mp4` 变体，用命中候选的作者与 ID 命名文件。普通视频推文的 `<video>` 通常是 `blob:`（MSE），走 `tweet-result` 路径取最高码率 mp4；`保存视频` 任务拿到 mp4 后直接保存 `.mp4`，不再做下面的 GIF 逐帧转码/剪贴板步骤。
5. 图片任务直接从 `<img>` 读取 `pbs.twimg.com/media/*` 地址并把 `name` 改为 `orig` 下载原图（优先页面 `fetch`，失败回退 `GM_xmlhttpRequest` + `Referer`），不请求 `tweet-result`、不转码视频；按 Content-Type/URL `format` 决定保存扩展名，默认转 PNG 写剪贴板，开启保存图片开关时额外保存原始字节。
6. 把 Blob 塞进隐藏的 `<video>`，按 `1/fps` 步进 `currentTime` 并等 `seeked`，`drawImage` 到 canvas；seek 采用流水线：当前帧取完像素就提前 seek 下一帧，把 seek 延迟藏在映射/LZW 编码期间，取色最后一帧后也会趁量化时预取编码首帧。
7. 抽样 6 帧做中位切分量化（最多 256 色），每个色盒缓存通道跨度只在切分时重算；5bit/通道缓存最近色映射并内联进逐帧循环；逐帧 LZW 编码改为 `Int32Array` 哈希表 + `Uint8Array` 输出，输出带 Netscape 循环扩展的 `GIF89a`，触发下载。
8. 任务调度：`activeJobs` 最多 2 个，其余进 `jobQueue`；任务带 `type: 'gif' | 'video' | 'image'`，共用同一队列。每个任务独立 toast 卡；GIF 任务有独立隐藏 `<video>` / canvas / mapper，两个 GIF 任务同时存在时 `videoToGif` 每帧编码后用 `scheduler.yield()`（回退 MessageChannel）让出事件循环，避免一个任务的同步编码饿死另一个任务的 `seeked`；单任务不 yield。注入菜单项用右键时的 `ctx` 快照，菜单之间互不串推文。

## 性能优化

`node dev/bench.cjs` 对同一视频（480×480 / 27 帧）预热后实测（输出与 v0.3.0 **逐字节一致**，SHA-256 `f78a8bb4…dc152e59`）：

| 优化 | 效果 |
|---|---|
| `videoToGif` 整体 | 约 **700ms → 350ms**（3 次中位 349.9ms，347–384ms） |
| LZW 编码（`Map` → 16K 槽 `Int32Array` 开放寻址哈希 + `Uint8Array` 输出） | 27 帧约 211ms → 113ms，逐字节一致 |
| `GifWriter.addFrame` 直接分配整帧 `Uint8Array`，去掉 JS 数组逐字节 `push` | 省约 30–40ms |
| `quantize` 缓存色盒跨度 | 约 65–80ms → 26ms，调色板完全相同 |
| seek 流水线（提前发起下一帧 seek，与映射/LZW 重叠） | 几乎隐藏全部 seek 等待 |
| 逐像素映射内联缓存查表 | 减少约 600 万次函数调用 |

真实 x.com 流程：
- 动画 GIF 推文直接在 DOM 拿到 `tweet_video/*.mp4` 直链，**跳过 `tweet-result` 接口**（省约 0.9–1.3s），`GM_xmlhttpRequest` 只发一次视频请求；测试代理下真实页面点击 → 下载事件约 **2.1s**（含 52KB 视频下载）。
- 直链 404/失效时自动回退 API 解析并重试下载，结果不变。

解析接口修复（v0.9.3）：
- 2026-12-19 X 修改 `cdn.syndication.twimg.com/tweet-result`：现在必须带 ID 派生签名参数（`getSignature`）和 `Origin: https://platform.twitter.com`，旧的无签名请求全部 403；实测补上后返回 200（样本 JSON 2053 字节）。
- Tampermonkey 需保持默认设置 `Allow HTTP headers to be modified by scripts: Yes`，否则 `Origin` 请求头可能被拦截而继续 403。

下载阶段优化（v0.9.2）：
- **右键预解析 + 悬停预下载**：无直链推文在右键时即发出 `tweet-result` 请求，悬停保存项即开始下载 mp4；点击时接管同一个请求，解析与下载等待被菜单交互时间隐藏。关闭菜单未点击会中止未接管请求。
- **请求去重缓存**：解析结果缓存 5 分钟（最多 20 条，失败不缓存）；下载结果缓存 60 秒（最多 3 条、约 32MB），同 URL 并发任务共用一次下载，GIF 与视频复用同一缓冲；重复保存同一推文不再产生网络请求。
- **GIF 超限早停**：`onprogress` 发现总长/已下载量超过 `maxMB` 立即 `abort()`，提示文案为 `GIF 转码视频超过 XMB 限制`；保存视频改用 `GM_download` 后不再受该限制。
- **页面 fetch 优先（v0.9.6）**：在 x.com / twitter.com 页面（或测试显式提供 `__twgifPageFetch`）下载 `video.twimg.com` 时，优先走页面上下文流式 `fetch`（`unsafeWindow.fetch`，脚本声明 `@grant unsafeWindow`）：走浏览器网络栈/连接复用，可能命中页面已播放视频的浏览器缓存；支持进度回调、`AbortController` 中止和 `maxMB` 超限早停。失败（CORS/CSP/网络/4xx/5xx）自动回退 `GM_xmlhttpRequest`。
- **403 回退链**：页面 fetch 失败 → `GM_xmlhttpRequest` → 若 403/429/5xx 则 350ms 后带 `Referer: https://x.com/` 重试一次 → 失败则换低码率变体 / 重新解析一次；预取失败不缓存、不提示，点击时重新走完整回退。
- **为什么没启用 Range 并发分片**：用 `node dev/download-bench.cjs --range` 对 26KB–11.2MB 的 8 个真实 `video.twimg.com` 样本实测，测试代理下 4 路 Range 并发并未优于单连接（代理抖动、连接建立耗时、部分分片超时），反而可能更慢，因此不默认启用；单连接下载仍是主路径。
- **`transfer-bench.cjs` 快速实测结论（v0.9.6）**：`x.com` origin 下页面 fetch 可正常返回 200（localhost origin 会被 `video.twimg.com` 403，因此 Benchmark 用 route 伪造 `https://x.com` 页面）；在 1 轮 / 10s 超时的快速测试中，页面 fetch 对 51KB/140KB/375KB 样本成功（约 1.7s/5.0s/7.6s），但测试代理抖动大、Range4 分片多次超时、headless 下浏览器缓存预热也未稳定命中，无法得出页面 fetch 冷请求稳定快于单连接的结论。保留页面 fetch 优先是因为在真实 x.com 页面里可命中已播放视频的浏览器缓存（ego 实测同一视频 Range 请求 3ms），且失败会无感回退 GM，不增加失败风险。
- 本身已是 240×240 的源图仍按默认宽度 480 放大输出（保持既有默认行为，输出文件与旧版一致）。

并发（最多 2 个任务）：
- 只重叠「下载 / seek / 取色」这些等待；编码仍是主线程同步 CPU 活，两个任务互相争抢，因此**总吞吐约 1.4–1.8 倍，单个任务会比独占时略慢**。
- 单任务路径不启用协作式 yield，基准耗时与输出与之前完全一致（`bench.cjs` SHA 不变）。
- LZW 用的 `lzwKeys/lzwVals` 是模块级共享缓冲，但 `lzwEncode` 全程同步、无 `await`，每次调用开头 `fill(-1)` 重置，多任务交替调用不会串数据。

## 已知限制

- 只对 X 自己会弹出右键菜单的区域生效（GIF/视频画面本身）：在视频下方 hover 控制条区域右键时 X 本身不弹菜单，脚本也不会注入。
- x.com 的右键菜单是延迟水合的，页面刚打开立刻右键可能 X 还没挂上菜单；稍等再右键即可。
- 只支持公开推文；私密/受保护推文接口返回 4xx，toast 会显示失败原因。
- `保存视频` 只支持 `video/mp4` 变体；长视频如果只提供 HLS（m3u8）变体，会提示 `保存失败：这条推文没有视频/GIF`，本期不做 m3u8 分片合并。
- `保存视频` 始终直接下载 `.mp4`，不受 GIF 的 `切换保存 GIF 文件` / `切换自动复制到剪贴板` 开关影响，也不会把视频写入剪贴板；主路径用 `GM_download` 直接写盘，不受 `设置 GIF 参数` 里的体积上限约束（该上限仅用于 GIF 转码）。脚本管理器不支持 `GM_download` 或落盘失败时回退到内存下载，大文件可能占用较多内存。
- 普通视频推文的 `<video>` 是 MSE `blob:`，需要请求 `tweet-result` 解析最高码率 mp4；GIF 推文的 `保存视频` 保存的是 X 源 `tweet_video/*.mp4`，分辨率通常较小。
- GIF 体积随宽度/帧率/时长增长；10 秒 480px/12fps 约 3–8MB，发微信可降到 320px/8fps。
- 只截取视频开头 `maxSeconds` 秒，暂不支持选择起始时间。
- 图片识别只覆盖 `pbs.twimg.com/media/*` 的推文图片；头像、emoji、外链网站图标不注入。同一推文多张图时只处理右键选中的那一张；保存文件名按 `<作者>_<推文ID>.<扩展名>`，连续保存多张可能由浏览器自动改名。
- 保存图片默认剪贴板是 `image/png` + `text/plain`（文件名）；jpg/webp 转 PNG 会增加转换时的内存和剪贴板体积，但开启保存图片文件时下载的仍是原始格式字节。原生剪贴板不可用/被拒时回退 GIF 同款 HTML data URL（`data-clipboard-formats="html"`），此时兼容性取决于粘贴软件是否解析 data URL。
- GIF 自动复制到剪贴板仍是 HTML data URL 方案：剪贴板里是 `text/html`（内嵌 data URL 的 `<img>`）+ `text/plain`（文件名），不是 `image/gif` 也不是文件列表。微信 4.x 能解析 data URL 得到动图，记事本等能粘出文件名；其他不支持 data URL 的应用无法显示动图，只能靠本地程序写剪贴板。
- `切换自动复制到剪贴板` 同时作用于 GIF 和图片；`切换保存 GIF 文件` 与 `切换保存图片文件` 是两个独立开关，默认都关闭。
- 双格式写入依赖 `navigator.clipboard.write`；生成完成时若标签页失焦被浏览器拒绝，会回退成只写 HTML（没有纯文本），微信仍可粘贴动图。
- X 大幅改版菜单 DOM（不再用 `role="menu"` / `role="menuitem"` / “复制 GIF 地址”“复制视频地址”字样）时需要调整 `enhanceMenus`；普通视频菜单有“第一个原生项”兜底，GIF 菜单没有文案锚点则不会注入 GIF 项。
- 并发最多 2 个任务：GIF 任务的视频仍受 `maxMB` 上限约束，峰值内存约为单任务的 2 倍（mp4 buffer + Blob + 帧缓冲）；保存视频走 `GM_download` 不占脚本视频内存；两个任务同时编码会互相抢 CPU，单任务完成时间变长。
- 开启保存文件后，两个任务几乎同时完成时会连续触发两次浏览器下载，Chrome 可能弹出「是否允许此网站下载多个文件」，需要手动允许；脚本已把两次下载间隔拉开 400ms。默认不保存文件时不会触发下载。
- 队列上限 10，超出会提示「任务队列已满」；排队中的任务仍持有右键时 `video` 的 DOM 引用，若推文已滚出虚拟列表会退回右键时的 `videoURL` 快照。
- 预取会产生提前请求：右键无直链视频会先发一次 `tweet-result` JSON 请求；悬停 `保存 GIF 图片` 会开始下载 mp4（悬停 `保存视频` 不预取）。未点击关闭菜单会尝试 `abort()`；若当前脚本管理器的 `GM_xmlhttpRequest` 不返回可中止句柄，则忽略结果并释放引用。
- 下载缓存上限：最多 3 条、约 32MB、TTL 60 秒；GIF/预取/回退路径的大视频在过期/淘汰前会占用对应内存，保存视频主路径 `GM_download` 不进入该缓存。解析缓存 TTL 5 分钟（最多 20 条）。
- 页面上下文 `fetch` 回退仅在 x.com / twitter.com 域名启用（依赖 `video.twimg.com` 的 `access-control-allow-origin: *`）；若被 X 的 CSP 或网络环境拦截，会继续回退到变体/接口重新解析，全部失败时保持原错误提示。
- `tweet-result` 依赖动态签名和 `Origin: https://platform.twitter.com`；若 Tampermonkey 关闭了「Allow HTTP headers to be modified by scripts」或 X 再次修改签名规则，普通视频的 `保存视频` 仍可能提示 `推文接口返回 403`。
- 画质面板里的预计体积由 `bitrate × duration_millis` 估算，实际 mp4 是 VBR，可能与真实体积相差 10%–30%；GIF 转码的真实 `maxMB` 限制仍以下载进度/实际字节为准，保存视频不受限制。

## 本地验证

`dev/` 下是验证脚本，需要 Node 22+、Edge 浏览器、`playwright-core`，并通过代理访问 X（默认 `http://127.0.0.1:10808`，可用环境变量 `TWGIF_TEST_PROXY` 覆盖）。

```powershell
# 1. 构建 + 语法检查（dev 测试读取根目录的构建产物，改过 src/ 后必须先构建）
npm run check

# 2. 准备 playwright-core（装到临时目录或 dev/node_modules）
$env:NODE_PATH = "C:\path\to\node_modules"

# 3. 剪贴板路线0单测：双格式写入 / 分块编码 / GM 回退 / 开关持久化
node dev/clipboard-test.cjs
#    → navigator.clipboard.write 写入同一 ClipboardItem 的 text/html（GIF data URL）+ text/plain（文件名）
#    → 小 GIF 与大 GIF（跨 0x8000 分块）base64 无损还原，两个 Blob 的 MIME 正确
#    → navigator.clipboard.write 被拒时回退 GM_setClipboard(html)，formats=["html"]
#    → 两者都失败只返回 { ok:false, formats:[] }，不影响任务
#    → 默认自动复制开启、保存文件关闭；两个菜单开关各自持久化并弹窗提示，重载后生效

# 3b. 本地 harness：模拟 X 菜单 DOM + GM_* API，真实下载并转码
#     先断言默认不保存文件，再切换开启保存以跑原有下载用例
#     同时校验剪贴板双格式、HTML 内嵌 GIF 与下载文件逐字节一致、toast 带“· 已复制”
node dev/e2e.cjs
#    → 默认保存关闭；切换后开启保存，toast/状态带 data-saved=saved
#    → 右键 GIF 视频 → 菜单 3 项（复制 GIF 地址 / 保存 GIF 图片 / 保存视频）
#    → 校验注入项（保存 GIF 图片 + 保存视频）与原生项计算样式逐项一致、hover 高亮一致
#    → Escape 关菜单；重新右键不重复注入
#    → 直接测 toast：解析不定进度动画、42%/100% 填充比例、完成后隐藏、深色主题换色
#    → 点击后跑完整任务（API 路径）：记录各阶段进度条（解析不定→下载 0..100→取色→编码），
#      校验填充比例=百分比、单调递增；下载 out.gif
#    → 截图 dev/toast-analyze.png、toast-download.png、toast-job.png、toast-dark.png
#    → directVideoURL 单测（mp4 src / query / <source> / poster 推导 / null）
#    → 直链任务：GM 只请求一次视频 URL，无“正在解析”，产出与 API 路径相同的 GIF
#    → 直链 404 回退：依次请求 badURL → tweet-result → 真实 mp4，显示解析进度条并成功
#    → 右键纯文字不注入；最终校验 GIF89a / 480x480 / 27 帧
#    → 引用卡片场景：右键卡片内 GIF 解析为被引用推文 ID（而非外层回复），文件名/候选回退均正确
#    → 并发场景：同时提交 3 个任务 → 2 个 running + 1 个 queued，峰值并发 = 2，
#      3 个 GIF 都下载成功且与主推文 GIF 字节一致，结束后无活动/排队任务

# 3c. 保存视频测试（本地捏造 mp4，不依赖外网）
node dev/video-test.cjs
#    → 普通视频菜单（复制视频地址 / 复制当前时间的链接）：在“复制视频地址”后注入保存视频，无额外 SVG、样式/hover 一致
#    → 原生文案无法识别时兜底克隆第一个原生项；重开不重复注入
#    → 普通视频保存：tweet-result 选最高码率 mp4 → 下载 作者_ID.mp4，字节与源 mp4 一致，不转码、不写剪贴板、不受保存开关影响
#    → GIF 推文菜单 3 项；保存视频走 DOM 直链，只请求一次视频 URL，下载 .mp4
#    → 仅 HLS 变体 → 保存失败提示且不产生下载
#    → 保存视频不受 maxMB 限制：GM_download 直链落盘只调一次 GM_download、不走 GM_xmlhttpRequest；无 GM_download 时回退内存下载仍成功

# 3d. 旧版紧凑菜单 / 新版菜单双 UI 适配测试
node dev/ui-test.cjs
#    → 旧版（30px/13px/带图标/data-highlighted）与新版（44px/15px/无图标/React 切换 class hover）
#      × GIF 菜单 / 普通视频菜单 × 保存 GIF 图片 / 保存视频
#    → 顺序、样式、图标规则（旧版替换下载箭头、新版不加 SVG）、hover 背景（含新版深色主题）与原生一致
#    → 点击两个注入项分别正确入队 GIF 任务（写剪贴板）与视频任务（下载 mp4、不写剪贴板）

# 3e. 预取 / 缓存 / 403 回退 / 超限早停（本地 mock，离线）
node dev/prefetch-test.cjs
#    → 右键即预解析 tweet-result（带 getSignature 参数 + Origin 头，含固定值断言），点击复用缓存不重复请求
#    → 普通视频弹出画质面板：最高画质置顶、显示分辨率/码率/预计体积，取消不建任务，选低画质下载对应变体
#    → 缺少时长显示“体积未知”；单变体/GIF 直链不弹画质面板直接下载
#    → 默认视频画质：非法值回退 ask；best/480p 直接下载对应变体且不弹窗；选档优先级断言
#    → 悬停保存项立即预下载，点击接管同一请求（只下载一次）
#    → 未点击关闭菜单（Escape）中止预下载、不建任务、不弹提示、不留缓存
#    → 页面 fetch 优先成功（不发 GM 下载）；页面 fetch 403 → GM → 带 Referer 重试成功；预取失败不缓存，点击重新下载成功
#    → 下载缓存复用（第二次 0 请求）、并发同 URL 只下载一次、LRU 上限 3 条
#    → GIF 任务进度超过 maxMB 立即 abort；解析失败不缓存并在点击时重试
#    → unified_card 视频卡片（mediaDetails 为空、变体在 card.binding_values.unified_card）解析与画质面板

# 4. 转码耗时基准（同一视频预热后跑 3 次，校验 SHA-256 与 v0.3.0 一致）
node dev/bench.cjs
#    → 打印 API/下载一次性准备耗时、每次 total / 取色采样 / 量化+首帧 / 其余帧编码
#    → 当前中位约 350ms（旧版约 700ms）

# 4b. 真实视频下载耗时基准（8 个样本：GIF 26KB–140KB、视频 375KB–11.2MB）
node dev/download-bench.cjs           # curl 单连接基线
node dev/download-bench.cjs --range   # 额外对比 4 路 Range 并发

# 4c. 浏览器下载链路 Benchmark（x.com origin 页面 fetch）：冷缓存 / 热缓存 / Range4 vs curl
NODE_PATH=<含 playwright-core 的 node_modules> node dev/transfer-bench.cjs
#    → 页面 fetch 走 x.com origin（localhost origin 会被 video.twimg.com 403）
#    → 输出各策略中位耗时、吞吐 MB/s 与成功次数；可设 TWGIF_BENCH_ROUNDS / TWGIF_BENCH_TIMEOUT

# 5. 真实 x.com 页面注入（分享链接）
node dev/e2e-x.cjs "https://x.com/tctm52/status/2133203457381384649"
#    → 校验真实原生菜单 class/计算样式/hover 与注入项（保存 GIF 图片 + 保存视频）完全一致
#    → 真实 X 原生项无图标时，注入项也不额外加图标
#    → 保存菜单截图 dev/menu.png
#    → 校验 lastCtx.videoURL 拿到 DOM 直链，点击后 GM 只请求 video.twimg.com（跳过 API）
#    → 30ms 采样记录 toast 各阶段：下载 determinate 进度条、取色/编码 determinate 进度条；
#      截图 dev/toast-real.png；日志打印点击 → 下载事件耗时（约 2.1s）
#    → 下载 out-x.gif（与 harness 的 out.gif SHA-256 一致）
#    → 再右键回复里的 GIF，下载 shenmouOkx_2133419896012931073.gif

# 5b) 真实 x.com 引用推文回归（回复里引用了另一个带 GIF 的帖子；X 的回复流会随时变化，
#     脚本会动态查找引用卡片内的 GIF，若该回复已删除/被折叠则会报错提示）
node dev/e2e-x-quote.cjs "https://x.com/vonzoxo/status/2133252463612571692"
#    → 右键引用卡片里的 GIF：解析 ID 为被引用推文而非外层回复
#    → 接口用被引用推文 ID 也返回同一 mp4；下载文件名为 被引用作者_被引用推文ID.gif

# 6. 导出首帧/中间帧 PNG 肉眼确认画面
node dev/render-frames.cjs
#    → dev/frame0.png、dev/frame-mid.png
```

`dev/gif-info.cjs` 是独立的极简 GIF 解析器，用来回读帧数、延迟、调色板和像素；`dev/harness.html` 是本地模拟页（包含 GIF/视频/图片夹具，记录 `window.__gmUrls` 供验证直链路径）；`dev/inspect-x.cjs` 用于诊断 x.com 当前 DOM 结构。所有 dev 测试都加载根目录的 `twgif.user.js`，因此改完 `src/` 要先 `npm run build` 再跑测试。

## License

[MIT](LICENSE) © 2026 yearzen1
