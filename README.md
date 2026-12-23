# twgif — X 推文 GIF / 视频右键保存油猴脚本

在 X（x.com / twitter.com）里右键推文中的图片、GIF 或视频，菜单里会多出 **保存图片**、**保存 GIF 图片**（GIF 推文）和 **保存视频**。

- **图片**：默认把原图以原生 `image/png` + 文件名写入剪贴板，不下载文件。
- **GIF**：在浏览器内转成真正的 `.gif`，默认直接写入剪贴板，不下载文件。
- **视频**：通过 `GM_download` 把原始 `.mp4` 直接写入下载目录，不转码、不受 GIF 体积上限约束。

分发产物是单文件、运行时零外部依赖：GIF 编码器（中位切分调色板 + LZW）内联在脚本里，不需要 ffmpeg、不需要 ffmpeg.wasm、不需要本地服务。源码按模块拆分在 `src/`，由 `npm run build` 生成根目录的 `twgif.user.js`。

采用 [MIT License](LICENSE)（Copyright © 2026 yearzen1）。

## 快速开始

1. 在浏览器安装 Tampermonkey 或 Violentmonkey。
2. 打开 Greasy Fork 脚本页，点「安装此脚本」：<https://greasyfork.org/zh-CN/scripts/611799>
3. 打开带图片/GIF/视频的公开推文，右键媒体画面，选择 `保存图片`、`保存 GIF 图片` 或 `保存视频`。

第一次使用请看 [快速入门](docs/tutorials/quick-start.md)。

## 文档导航

文档按 [Diátaxis](https://diataxis.fr/) 四象限组织：

### 我想学：从零跑通

- [快速入门：安装并保存第一条推文媒体](docs/tutorials/quick-start.md)

### 我想做：完成具体任务

- [如何保存 GIF、视频和图片](docs/how-to/save-media.md)
- [如何配置保存、复制、画质与 GIF 参数](docs/how-to/configure.md)
- [保存失败或结果异常时怎么办](docs/how-to/troubleshoot.md)
- [如何构建、发布与更新脚本（维护者）](docs/how-to/release.md)
- [如何在本地运行测试与基准（维护者）](docs/how-to/run-tests.md)

### 我想查：查参数、状态与限制

- [菜单注入与新旧 UI 规格](docs/reference/menu-injection.md)
- [设置项、默认值与存储键](docs/reference/settings-and-storage.md)
- [任务状态、toast 与 data 属性](docs/reference/task-status.md)
- [剪贴板格式与回退链](docs/reference/clipboard.md)
- [源码模块与开发工具](docs/reference/source-layout.md)
- [网络请求、缓存与超限规则](docs/reference/networking.md)
- [已知限制](docs/reference/limitations.md)

### 我想懂：理解原理与取舍

- [整体架构与工作流程](docs/explanation/architecture.md)
- [为什么 GIF 剪贴板叫「路线0」](docs/explanation/clipboard-route-0.md)
- [下载、预取与 403 回退的设计取舍](docs/explanation/networking.md)
- [GIF 编码性能与并发取舍](docs/explanation/performance.md)
- [为什么克隆 X 原生菜单](docs/explanation/menu-and-ui.md)

## License

[MIT](LICENSE) © 2026 yearzen1
