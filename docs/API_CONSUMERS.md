# 公开入口使用情况与退役记录

只有 `@attestkern/kernel` 顶层与保留的具名子路径可被宿主导入。2026-12-24 发布的 `0.1.0-alpha.66` 曾对部分旧入口声明弃用；用户随后明确要求不再预留，2026-12-25 已删除四个整组旧入口和全部兼容导出，随 `0.1.0-alpha.67` 正式发布。本文件记录最终状态与保留入口的现有仓内测试依据。

## 已退役入口

以下 `package.json#exports` 条目和对应源码文件已删除，旧包名 `import` 不再可解析：

| 原入口 | 原用途 | 替代或保留路径 |
| --- | --- | --- |
| `@attestkern/kernel/contracts` | 端口、配置、事件与错误类型桶 | 顶层已有端口和错误类型；其余用保留公开签名推导或直接使用内部契约源码（仅仓内） |
| `@attestkern/kernel/adapters` | 默认/可选适配器、模型注册与旧快照导出 | 顶层已有适配器实现；`/receipts` 的 `Ed25519AgentIdentity`；`/maintenance` 的 `GitWorkspaceSnapshot` |
| `@attestkern/kernel/runtime` | 运行时过渡宽桶 | 顶层 SDK 和保留的具名入口（`/embed`、`/maintenance`、`/mcp` 等）；其余实现留内部，不承诺路径 |
| `@attestkern/kernel/protocols` | MCP/ACP/A2A 过渡桶 | `/mcp`、`/embed`；ACP 仅仓内集成测试直接导入实现 |

不保留源码转发壳、弃用期兼容路径或 `/extension` 空入口。顶层 SDK 未变，仍为 60 个符号，`api:check` 的 610 条声明快照保持一致；`pkg.subpaths` 从 18 调整为 14（2 根 + 12 curated），预算上限同步收紧为 14。

## 保留入口与仓内证据

仓内示例、集成、契约和覆盖率测试仍可直接从内部实现导入来验证被保留的行为；这类导入不属于公开承诺。

| 入口 | 现有依据 |
| --- | --- |
| 顶层 SDK | SDK 签名快照、README、[包外契约](../tests/contract/sdkPackage.test.ts) |
| `/embed` | A2A 协议、身份验签、文件租约、工作流（含默认子任务运行时） |
| `/receipts` | 回执签发/复核、委托身份与链、JCS、审计证据 |
| `/mcp` | MCP 服务端装配、任务循环、MRTR 恢复、连接桥 |
| `/maintenance` | 检查点、会话保留、临时产物清扫和 Git 快照 |
| `/tools` / `/sandbox` / `/governance` / `/eval` / `/agui` / `/workbench` / `/workbench-view` | 各自具名导出与契约/集成/覆盖率测试 |

[模块手册](modules/README.md#仓内入口引用)给出包名、源码与构建入口的当前引用统计；[模块依赖图](ARCHITECTURE.md)记录入口数 13。

## 扩展演练（不预留公开入口）

三项扩展演练的公开路径只保留顶层 SDK 和保留子路径可观察的能力：模型配置直接提供 `ModelPort`，因此不绑定一个私有模型注册表公开导出；工具包只通过宿主传入的 `ToolPort` 安装；问答协议保持顶层任务端口。模型注册与插件管理器的实现保留为内部模块，其行为由[模型注册单元测试](../tests/unit/modelAdapterRegistryInjection.test.ts)与[插件/协议测试](../tests/contract/sdkPackage.test.ts)直接验证。
