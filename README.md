# OmniKernel

从 OmniHarness 切出的独立内核项目（2026-11-02 首次切分）。

- `src/contracts`：端口 / schema / 错误 / SDK 类型（零实现）
- `src/kernel`：主循环、上下文、工具、门禁、审计、存储、编排
- `src/protocols`：ACP / MCP / A2A / AG-UI
- `src/compat/apps`：从应用层借来的共享件（jsonRpc / 传输 / DI 键），**待下沉为 kernel 自有模块**

## 边界

只依赖 `contracts`；不依赖应用层的 UI / CLI。`compat/` 是过渡物，目标是清零。

## 构建

```bash
npm install
npm run typecheck
npm run build
```
