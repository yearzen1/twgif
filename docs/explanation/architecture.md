# 整体架构与工作流程

本文解释脚本从右键到产出的完整链路，以及各模块为什么这样分工。精确参数和模块列表见 [源码模块与开发工具](../reference/source-layout.md) 与 [网络请求、缓存与超限规则](../reference/networking.md)。

## 入口与事件流

1. `document` 捕获阶段监听 `contextmenu`：用 `document.elementsFromPoint` 找光标下的 `<video>` 或推文媒体图片 `<img>`（`pbs.twimg.com/media/*`，排除头像/emoji；上层常有暂停/遮罩按钮，不能只看 `e.target`）。
2. 沿媒体元素的祖先由近到远收集候选推文：优先取包裹媒体的 `a[href*="/status/"]`，再取各层祖先里的状态链接（引用推文卡片内即被引用推文自身的链接，不依赖操作栏 `[role="group"]`），最后回退解析 `location.pathname`。第一个候选作为主推文，其余保留为接口解析的回退候选。
3. `MutationObserver` + 短延时重试扫描可见菜单：识别原生「复制图片地址」/「复制 GIF 地址」/「复制视频地址」（中英文）并分别注入 `保存图片` / `保存 GIF 图片` / `保存视频`；文案无法识别时兜底克隆第一个原生项注入 `保存视频`（图片菜单同样兜底）。DOM 观察只在右键菜单会话期间启用，菜单关闭或 3 秒内未出现菜单即 `disconnect()`，避免永久轮询。

菜单注入细节见 [菜单注入与新旧 UI 规格](../reference/menu-injection.md)。

## 三类任务

队列在 `src/jobs/queue.js`，`activeJobs` 最多 2 个，其余进 `jobQueue`。任务带 `type: 'gif' | 'video' | 'image'`，共用同一队列，每个任务一张独立 toast 卡。

### 视频任务

- 点击注入项：先接管（pin）悬停预取，避免随菜单收起被取消；再收起 X 菜单（派发 `Escape`）。
- 普通视频推文先解析画质（弹窗或按默认档位），然后通过 `GM_download` 直接把源 mp4 写入下载目录。
- 有 DOM 直链时优先直链；直链不存在或失败时按候选 ID 请求 `tweet-result` 并挑 `video/mp4` 变体，用命中候选的作者与 ID 命名文件。
- 落盘失败或管理器不支持 `GM_download` 时，回退到内存下载路径（同样不受 `maxMB` 限制）。

### GIF 任务

- 取得源视频字节：优先 DOM 直链，失败回退接口解析与变体重试；下载走页面 fetch 优先 / `GM_xmlhttpRequest` 回退，并用 `maxMB` 保护内存。
- 把 Blob 塞进隐藏 `<video>`，按 `1/fps` 步进 `currentTime` 并等 `seeked`，`drawImage` 到 canvas。
- seek 采用流水线：当前帧取完像素就提前 seek 下一帧，把 seek 延迟藏在映射/LZW 编码期间；取色最后一帧后也会趁量化时预取编码首帧。
- 抽样 6 帧做中位切分量化（最多 256 色），每个色盒缓存通道跨度只在切分时重算；5bit/通道缓存最近色映射并内联进逐帧循环；逐帧 LZW 编码使用 `Int32Array` 哈希表 + `Uint8Array` 输出，输出带 Netscape 循环扩展的 `GIF89a`。
- 完成后按开关保存 `.gif` 和/或写入剪贴板。

编码优化细节见 [GIF 编码性能与并发取舍](performance.md)。

### 图片任务

- 直接从 `<img>` 读取 `pbs.twimg.com/media/*` 地址，把 `name` 改为 `orig` 下载原图。
- 优先页面 `fetch`，失败回退 `GM_xmlhttpRequest` + `Referer`；不请求 `tweet-result`，不转码视频。
- 按 Content-Type/URL `format` 决定保存扩展名；默认转 PNG 写剪贴板，开启保存图片开关时额外保存原始字节。

## 模块分工与依赖方向

- `src/api/*` 负责推文接口、签名与变体数据。
- `src/net/*` 负责底层请求、直链落盘、下载缓存、预取与 403 重试。
- `src/media/*` 负责推文定位、图片识别和视频逐帧取样。
- `src/jobs/*` 组合网络与媒体能力，驱动 `video` / `gif` / `image` 任务。
- `src/output/*` 负责文件保存和剪贴板写入。
- `src/ui/*` 负责菜单、画质面板、toast 与主题探测。
- `src/core/*` 是无 DOM 依赖的 GIF 编码与异步工具。

`queue.js` 通过 `registerJobRunners` 注入执行器，避免与具体任务模块循环依赖。各模块职责见 [源码模块与开发工具](../reference/source-layout.md#源码模块)。

## 并发与隔离

- 每个任务独立 toast 卡；GIF 任务有独立隐藏 `<video>` / canvas / mapper。
- 两个 GIF 任务同时存在时，`videoToGif` 每帧编码后用 `scheduler.yield()`（回退 MessageChannel）让出事件循环，避免一个任务的同步编码饿死另一个任务的 `seeked`；单任务不 yield。
- 注入菜单项使用右键时的 `ctx` 快照，菜单之间互不串推文。

## 相关文档

- 下载与回退的设计取舍：[下载、预取与 403 回退的设计取舍](networking.md)
- 剪贴板方案取舍：[为什么 GIF 剪贴板叫「路线0」](clipboard-route-0.md)
- 性能数据：[GIF 编码性能与并发取舍](performance.md)
