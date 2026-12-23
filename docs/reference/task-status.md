# 任务状态、toast 与 data 属性

## 进度阶段

底部居中的 `#twgif-toasts` 容器纵向堆叠多张 16px 圆角任务卡，颜色跟随 X 菜单（`bg` / `fg` / `border`）。每张卡片结构相同：左侧阶段文案、右侧等宽百分比、下方 4px 圆角轨道 + X 蓝 `#1d9bf0` 填充。

| 阶段文案 | 进度条 |
|---|---|
| `正在解析…` | 不定进度：35% 宽的蓝色段在轨道里循环滑动（接口请求没有可测量百分比） |
| `正在下载视频…` | 确定性进度：`GM_xmlhttpRequest` 的 `onprogress` 或 `GM_download` 的进度回调，`loaded / total` 更新宽度与百分比；拿不到 `total` 时回退为不定进度 |
| `正在取色…` | 确定性进度：抽样帧数 / 总抽样帧数 |
| `正在生成 GIF…` | 确定性进度：已编码帧数 / 总帧数 |
| `已复制…` / `已保存…` / `生成失败…` / `保存失败…` | 隐藏进度条，只显示文字（成功 3s / 失败 5s 后淡出） |

其他行为：

- 填充宽度不设 CSS 过渡，实时等于百分比。
- 深色主题按菜单背景亮度自动切换轨道色（浅色 `rgba(15,20,25,.1)`、深色 `rgba(255,255,255,.18)`）。
- 不注入 `<style>`；不定进度用 Web Animations API，避免 x.com CSP 影响。
- 轨道带 `role="progressbar"`、`aria-valuemin/max`，确定性进度带 `aria-valuenow`。

## 任务卡属性

| 属性 | 取值 |
|---|---|
| `data-twgif-job` | 任务序号 |
| `data-job-type` | `gif` / `video` / `image` |
| `data-state` | `queued` / `running` / `done` / `failed` |
| `data-mode` | `indeterminate` / `determinate` / `hidden` |
| `data-saved` | `saved` / `skipped` |
| `data-clipboard` | `copied` / `off` / `failed` |
| `data-clipboard-formats` | `png+text` / `html+text` / `html` / `none` |

任务卡完成后 3s（失败 5s）淡出并从 DOM 移除。单例通知卡保留 `id="twgif-toast"`，用于 `未找到推文信息`、`任务队列已满` 等一次性提示。

## GIF 任务完成状态

| 保存文件 | 自动复制 | 结果 | toast | `data-saved` / `data-clipboard` / `data-state` |
|---|---|---|---|---|
| 关 | 开 | 只进剪贴板 | `已复制 <文件名>` | `skipped` / `copied` / `done` |
| 开 | 开 | 下载 + 进剪贴板 | `已保存 <文件名> · 已复制` | `saved` / `copied` / `done` |
| 开 | 关（或复制失败） | 只下载 | `已保存 <文件名>` | `saved` / `off` 或 `failed` / `done` |
| 关 | 开 | 剪贴板写入失败 | `复制失败：<文件名>（未保存文件）` | `skipped` / `failed` / `failed` |
| 关 | 关 | 两者都不做 | `已生成 <文件名>（保存与复制均已关闭）` | `skipped` / `off` / `done` |

## 视频任务完成状态

成功：

- toast：`已保存 <作者>_<推文ID>.mp4`
- `data-job-type="video"`、`data-state="done"`、`data-saved="saved"`、`data-clipboard="off"`、`data-clipboard-formats="none"`

失败：

- toast：`保存失败：<原因>`，`data-state="failed"`

## 图片任务完成状态

默认（只进剪贴板）：

- toast：`已复制 <作者>_<推文ID>.<扩展名>`
- `data-job-type="image"`、`data-state="done"`、`data-saved="skipped"`、`data-clipboard-formats="png+text"`（回退 HTML 时为 `html`）

开启保存图片文件后额外下载原始字节，`data-saved="saved"`。复制失败且未开启保存文件时 toast 为 `复制失败：...（未保存文件）`、`data-state="failed"`。

## 相关文档

- 剪贴板格式与回退链：[剪贴板格式与回退链](clipboard.md)
- 队列上限与并发：[设置项、默认值与存储键](settings-and-storage.md#队列与并发)
