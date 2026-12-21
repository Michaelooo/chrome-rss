# AGENTS.md

本项目为 Chrome 扩展（Manifest V3），本地验证时 Chrome 直接加载 `dist/` 目录。

## 构建约定

- **每次修改代码或静态资源后，必须执行 `pnpm build`** 重新生成 `dist/`，方便用户直接在浏览器扩展中验证。
- 该项目级规则**覆盖**全局“前端相关不运行 build”的默认规则。
- 修改前/后验证顺序：先确保 `npx vitest run` 与 `pnpm type-check` 通过，再运行 `pnpm build`。
