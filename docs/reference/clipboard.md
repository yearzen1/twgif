# 剪贴板格式与回退链

## 保存图片：原生 `image/png`

图片任务下载完成后，脚本用 `ClipboardItem` 写入 `image/png` + `text/plain`（文件名）：

- jpg/webp 等非 PNG 图片先用 canvas 转成 PNG；成功后 `data-clipboard-formats="png+text"`，微信、聊天软件和文档可直接粘贴静态图。
- `navigator.clipboard.write` 不可用、被拒或转 PNG 失败时，回退到 HTML data URL：`GM_setClipboard('<img src="data:image/...;base64,...">', 'html')`，`data-clipboard-formats="html"`。
- PNG 转换只影响剪贴板内容；开启保存图片文件时下载的仍是原始图片字节（保留原格式与扩展名）。

## GIF：路线0

GIF 生成完成后，脚本用 `navigator.clipboard.write()` 一次写入两种格式的同一个 `ClipboardItem`（不依赖是否保存文件）：

| MIME | 内容 | 能粘到哪 |
|---|---|---|
| `text/html` | `<img src="data:image/gif;base64,<完整 GIF 的 base64>" alt="<作者>_<推文ID>.gif">` | 微信 4.x 实测可识别并作为会动的 GIF 预览、发送 |
| `text/plain` | 文件名 `<作者>_<推文ID>.gif` | 记事本、搜索框、终端、代码编辑器等只读纯文本的应用 |

状态与回退：

- **双格式成功**：`data-clipboard="copied"`、`data-clipboard-formats="html+text"`；保存关闭时 toast 为 `已复制 <文件名>`，保存开启时为 `已保存 <文件名> · 已复制`。
- **回退**：`navigator.clipboard.write` 被拒（例如生成期间切走标签页）或不可用，回退到 `GM_setClipboard(html, 'html')` 只写 HTML；toast 仍按保存开关显示，`data-clipboard-formats="html"`（没有纯文本回退）。
- **全部失败**：保存开启时退回 `已保存 <文件名>`（`data-clipboard="failed"`、`data-clipboard-formats="none"`），任务仍算成功；保存关闭时 toast 显示 `复制失败：<文件名>（未保存文件）` 且 `data-state="failed"`。
- **关闭复制开关**：`data-clipboard="off"`，不调用剪贴板。
- 多任务并发时剪贴板里保留最后完成的那个 GIF；开启保存时下载文件与旧版逐字节一致，不改变 GIF 编码。

## 相关存储键

- `twgif.copy`：`{ enabled }`，默认开启。
- `twgif.save`：`{ enabled }`，默认关闭（`{ enabled: false }` 需要显式切换后才写入）。
- `twgif.imageSave`：`{ enabled }`，默认关闭。

字段定义见 [设置项、默认值与存储键](settings-and-storage.md#开关存储结构)。切换后弹窗提示 `已开启` / `已关闭`。

## 相关文档

- 原理与兼容性取舍：[为什么 GIF 剪贴板叫「路线0」](../explanation/clipboard-route-0.md)
- 粘贴异常排查：[保存失败或结果异常时怎么办](../how-to/troubleshoot.md#粘贴-gif-看不到动画)
- 任务卡状态与 toast：[任务状态、toast 与 data 属性](task-status.md)
