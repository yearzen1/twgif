# 为什么克隆 X 原生菜单

脚本不自己画右键菜单，而是找到当前可见的 `[role="menu"]` 里的原生 `[role="menuitem"]`，克隆整个节点后插到它后面。原因与取舍如下。具体注入规则和新旧 UI 规格见 [菜单注入与新旧 UI 规格](../reference/menu-injection.md)。

## 克隆而不是自建菜单

- X 的原生菜单会随版本在紧凑菜单（30px/13px/带图标）与新版菜单（44px/15px/无图标/React 切换 class hover）之间变化。自建菜单很难跟住尺寸、配色、圆角、hover 动效和深色主题。
- 克隆原生节点并替换文字/图标，可以自动继承当前菜单的结构、class、主题和 hover 行为，`保存图片`、`保存 GIF 图片`、`保存视频` 共用一套逻辑。
- 插入统一用 `insertAdjacentElement('afterend', ...)`，不依赖 wrapper 结构；文字匹配取最深层匹配节点，兼容 `div.lbl` 与 `div > span`。
- 只注入 X 原生菜单允许的项，不额外叠加浮动按钮，减少对页面布局的干扰。

## 兜底与风险

- 文案无法识别时，视频菜单克隆第一个原生 `menuitem` 注入 `保存视频`，图片菜单同样兜底；GIF 菜单没有文案锚点则不注入。
- 这是以 X 菜单 DOM 结构为契约的方案：X 大幅改版 DOM（不用 `role="menu"` / `role="menuitem"` 或文案变化）时需要更新 `enhanceMenus`。

## 新旧 UI 的 hover 探测

- 旧版紧凑菜单由脚本手动补 `data-highlighted`，命中原生高亮 CSS。
- 新版菜单原生 hover 由 React 切换 class 加背景，没有稳定的 CSS 可复用。脚本在克隆完成后对原生锚点做一次合成 `mouseover` 探测，等背景过渡稳定后记录实际计算出的 hover 背景色并内联到注入项；每次右键重新探测，明暗主题都跟随。
- 图标规则：旧版原生项带 `<svg>` 时原位替换为同规格 `viewBox="0 0 24 24"` 下载箭头；新版原生项无图标时注入项保持纯文字，不额外加图标。

## toast 主题与 DOM 注入策略

- 底部进度 toast 的颜色取自当前 X 菜单的计算样式（浅色主题白底黑字、深色主题跟随菜单深色底），让进度卡看起来属于同一套界面。
- 不注入 `<style>`，不定进度用 Web Animations API，避免 x.com CSP 影响；确定性进度宽度实时等于百分比。

## 菜单观察器生命周期

`MutationObserver` 只在右键菜单会话期间运行，菜单关闭或 3 秒内未出现菜单即 `disconnect()`。这样既能在 X 延迟水合菜单出现后及时注入，又不会在一次右键后永久每 60ms 扫描页面。

## 相关文档

- 精确匹配文案、插入顺序与 `data-*` 标记：[菜单注入与新旧 UI 规格](../reference/menu-injection.md)
- toast 阶段与任务状态：[任务状态、toast 与 data 属性](../reference/task-status.md)
- 排查菜单不出现：[保存失败或结果异常时怎么办](../how-to/troubleshoot.md#右键后没有出现脚本菜单项)
