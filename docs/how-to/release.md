# 如何构建、发布与更新脚本（维护者）

## 构建脚本

在仓库根目录执行：

```powershell
npm install        # 仅首次：安装构建期依赖 esbuild（运行时仍零依赖）
npm run build      # 生成根目录 twgif.user.js
npm run check      # 构建并做 node --check 语法检查
```

`twgif.user.js` 是**构建产物**，不要直接手改。修改 `src/` 里的源码后运行 `npm run build`，把 `src/` 和重新生成的 `twgif.user.js` 一起提交。

## 发布新版本

1. 在 `src/meta.txt` 里把 `// @version` 调高（如 `0.9.1` → `0.9.2`）。
2. 运行 `npm run build` 重新生成 `twgif.user.js`。
3. 提交 `src/` 与 `twgif.user.js`，并执行 `git push`。
4. Greasy Fork 通过仓库配置的 GitHub Webhook（push 事件）拉取新版本。
5. 用户端脚本管理器检测到更高版本后自动更新。

注意：

- 只改代码不升 `@version` 时，Greasy Fork 会同步代码，但脚本管理器不会提示用户更新。
- 手动粘贴 `twgif.user.js` 安装的旧副本不会自动更新，用户需要从 Greasy Fork 安装链接重装一次。

## 仓库与同步配置

- 源码仓库：<https://github.com/yearzen1/twgif>
- raw 地址：`https://raw.githubusercontent.com/yearzen1/twgif/main/twgif.user.js`
- Greasy Fork 脚本页：<https://greasyfork.org/zh-CN/scripts/611799>
- Greasy Fork 通过「从 URL 导入」绑定上述 raw 地址，同步方式为自动；仓库已配置 GitHub Webhook，push 后 Greasy Fork 立即同步并自动转为 Webhook 同步方式。

## 发布前验证

至少运行 `npm run check`；涉及浏览器行为时按 [如何在本地运行测试与基准（维护者）](run-tests.md) 执行对应测试。源码模块与职责见 [源码模块与开发工具](../reference/source-layout.md)。
