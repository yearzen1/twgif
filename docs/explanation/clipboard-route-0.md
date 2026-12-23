# 为什么 GIF 剪贴板叫「路线0」

本文解释 GIF 剪贴板为什么采用 HTML data URL 方案，以及它的兼容性边界。格式与状态字段见 [剪贴板格式与回退链](../reference/clipboard.md)。

## 问题背景

纯 Web / 纯油猴无法把 `image/gif` 或文件列表（`CF_HDROP`）写进系统剪贴板，也没有跨浏览器的「写入任意 MIME 剪贴板」接口能稳定携带动态 GIF。脚本能做到的是通过 `navigator.clipboard.write()` 写入浏览器允许的 MIME，或在失败时回退到 `GM_setClipboard`。

## 为什么以前只能粘到微信、看不到纯文本

旧版只用 `GM_setClipboard(html, 'html')`，它只写入单一的 `CF_HTML`，没有 `CF_UNICODETEXT`。微信恰好会解析 HTML 里的 data URL，所以能动；记事本 / 搜索框只读 `text/plain`，拿不到内容就粘不出来。

现在的做法是优先用 `navigator.clipboard.write()` 一次写入同一个 `ClipboardItem` 的两种格式：

- `text/html`：把整个 GIF 藏进 `<img src="data:image/gif;base64,...">`
- `text/plain`：文件名

这样支持 HTML 的应用有机会识别动图，只读纯文本的应用至少能粘贴出文件名。若原生双格式写入被拒，再回退到只写 HTML。

## 为什么仍叫「路线0」

能否保留动画完全取决于粘贴方是否解析 HTML 里的 data URL：

- 本机微信 4.x 已实测能解析 `<img src="data:image/gif;base64,...">` 并保留动画（2026-12，加入纯文本回退前）；其他不支持 data URL 的软件依然看不到动图。
- 要普遍支持动图粘贴，需要本地助手写 `CF_HDROP` + 首帧位图（`CF_DIB`，可选再加 data URL HTML），这超出了单文件油猴脚本的范围。
- 微信在 Windows 上同时看到 `CF_HTML` 和 `CF_TEXT` 时优先读 `CF_HTML`；如果某个版本改为粘出文件名文本而不是动图，需要再适配。

## 代价与取舍

- 写剪贴板时会额外构造一份约 1.33 倍 GIF 体积的 base64 字符串；几 MB 的 GIF 内存开销可忽略。
- 用 HTML data URL 换取「零外部依赖、单文件脚本」的可移植性；需要可靠文件时直接开启 `切换保存 GIF 文件`。
- 多任务并发时剪贴板里保留最后完成的结果，这是系统剪贴板单例的自然结果。
- 生成期间切走标签页可能失去 `clipboard-write` 权限，触发回退到只写 HTML；这是浏览器权限模型决定的。

## 相关文档

- 格式、回退链与 `data-clipboard-*` 状态：[剪贴板格式与回退链](../reference/clipboard.md)
- 粘贴异常排查：[保存失败或结果异常时怎么办](../how-to/troubleshoot.md#粘贴-gif-看不到动画)
