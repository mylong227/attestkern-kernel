# 公开入口的使用情况与迁移顺序

阶段 5.4 盘点，含 5.5 第十二批迁移后的结果。当前只有 `@attestkern/kernel` 顶层是稳定 SDK。子路径仍可使用，具体用途见 [API 文档](API.md)。本批没有新增或删除包入口，也没有删除已公开的名字。

## 宿主接入

三个宿主示例已按[导入迁移对照表](API.md#导入迁移对照表)改用 `/embed` 和 `/maintenance`。工作台示例继续使用 `/workbench`。

架构负责人按 [ADR-004](adr/ADR-004-public-api-layering.md) 管理迁移。[宿主示例测试](../tests/contract/hostIntegrationExamples.test.ts)覆盖跨进程竞争、检查点还原和挂起恢复。[会话完整性测试](../tests/integration/sessionIntegrity.test.ts)保留旧租约调用，验证新旧调用互斥和失主通知。替代方案正式发布并公告弃用后保留一个完整的 minor 版本，期满复核调用方和包导出后才能删除旧入口。

[中断恢复契约](../tests/contract/interruptResume.test.ts)仅用顶层 SDK 创建两个内核实例，经 JSONL 存档恢复挂起请求。原有的事件配对、补录和命令校验断言保留在[单元测试](../tests/unit/interruptResume.test.ts)。[恢复集成测试](../tests/integration/resumeKernel.test.ts)和会话完整性测试从实现文件装配内部测试场景。`/runtime` 在这两份测试中只保留旧宿主租约互斥所需的 `AsyncFileLock`。

[身份委托契约](../tests/contract/delegationWiring.test.ts)从 `/receipts` 同时导入签发身份和委托链。旧的 `/adapters` 导入仍可使用。

[协议集成测试](../tests/integration/latestProtocolKernel.test.ts)从 `AgentResult` 取得挂起请求列表类型，[MCP 输入回路测试](../tests/contract/mcpTaskLoop.test.ts)从 `McpMrtrResumeBridge.resolve` 取得单条请求类型。两处均已迁离 `/contracts`。

[A2A 契约测试](../tests/contract/a2aProtocolContract.test.ts)从 `/embed` 导入协议方法、名片类型和验签类。集成测试用 `kernel.serveA2a()` 创建服务，从该方法的返回值推导句柄类型。旧入口保留兼容性覆盖，直接构造服务端的宿主仍可使用 `/protocols`。

## 扩展和测试代码

- **AG-UI**。`/agui` 具名保留 4 个运行时值和 37 个纯类型。[事件映射](../tests/unit/aguiRedaction.test.ts)、[事件流](../tests/coverage/wave5/sweep/protocolsCodec.coverage.test.ts)和[协议一致性](../tests/unit/agUiConformanceVerifier.test.ts)测试与 HTTP 服务契约共用此入口。
- **协议兼容性**。`/protocols` 具名保留 49 个运行时值和 91 个纯类型。[入口兼容测试](../tests/coverage/wave4/receipts-evolution/zero/rootEntries.zero.test.ts)核对与 `/mcp`、`/embed` 共用的 8 个导出，并通过旧入口构造 MCP 文本内容块。
- **适配器兼容性**。`/adapters` 具名保留 72 个运行时值和 41 个纯类型。[模型注册测试](../tests/unit/modelAdapterRegistryInjection.test.ts)从该入口获取注册表工厂，验证查找规格、创建模型、实例隔离和重复标识拒绝。
- **运行时兼容性**。`/runtime` 具名保留 173 个运行时值和 225 个纯类型。[旧子路径契约](../tests/contract/bplusRemainderWiring.test.ts)继续从此入口调用恢复守卫和可观测性字段归并器。[入口加载测试](../tests/coverage/wave2/assembly-memory/runtimePublic.coverage.test.ts)覆盖 `ServiceKeys` 和 `PermissionDeniedError`，并用 `BundledSource` 装配 `PluginRegistry`，验证离线查询命中和未命中。
- **记忆提取器**。[记忆目录工具契约](../tests/contract/memoryDirectoryTool.test.ts)从 `/tools` 的 `MemoryConsolidator` 构造参数推导提取器类型。`/contracts` 的 236 个导出均已具名，仍可直接导入 `MemoryExtractorPort`。
- **扩展 SPI 的范围**。注册工厂、规格和注册表查询属于候选扩展接口。配置装配器、内部贡献清单、默认注册表的构造细节留在实现层。独立的 `/extension` 尚未发布。宿主不应导入 `src/kernel/**` 或 `dist/**`。
- **测试替身**。保留示例实际使用的顶层 `MockModel`、`MemoryStorage`、`SilentEventPort`。仓内专用替身和 `tests/fixtures` 保持私有。当前没有 `/testing` 入口。演示用的 `AutoApproval` 和 `PassthroughSandbox` 不提供人工审核或系统隔离，原有组合检查继续生效。

## 仓内证据

按 `package.json#exports` 对照包名和对应的源码、构建入口。表内按引用文件去重，同一文件可以引用多个入口。示例列包括 5 个普通示例和 3 个宿主集成示例。集成和契约测试列统计直接导入入口的文件，包含类型导入。README 的代码示例只导入顶层 `AttestKernel`，文字列出的子路径不计入。未统计动态拼接路径和仓外应用，零引用不能作为删除依据。

| 入口 | 示例 | 集成测试 | 契约测试 | 其他证据与归属 |
| --- | ---: | ---: | ---: | --- |
| 顶层 | 8 | 7 | 38 | SDK 签名快照，README 和一致性脚本 |
| `/runtime` | 0 | 1 | 1 | 会话租约兼容和[旧子路径导出检查](../tests/contract/bplusRemainderWiring.test.ts) |
| `/adapters` | 0 | 0 | 0 | 模型注册单元测试和存量适配器导入 |
| `/contracts` | 0 | 0 | 0 | [旧入口兼容测试](../tests/unit/contractsPublic.test.ts)检查运行时导出和类型导入 |
| `/protocols` | 0 | 0 | 0 | [旧入口覆盖测试](../tests/coverage/wave4/receipts-evolution/zero/rootEntries.zero.test.ts)仍使用 |
| `/embed` | 2 | 2 | 20 | 嵌入配置、A2A 协议与名片验证、适配器组合检查、文件租约及工作流 |
| `/mcp` | 0 | 2 | 7 | MCP 任务、恢复和连接 |
| `/agui` | 0 | 0 | 1 | [AG-UI 服务契约](../tests/contract/aguiServeWiring.test.ts)覆盖 HTTP/SSE 和鉴权 |
| `/sandbox` | 0 | 2 | 4 | 代理认证和转发 |
| `/workbench` | 2 | 0 | 3 | 工作台及 Web 示例使用 `WorkbenchServer` |
| `/workbench-view` | 0 | 0 | 0 | `scripts/workbenchViewCheck.ts` 单独检查浏览器构建入口 |
| `/receipts` | 0 | 0 | 22 | 身份委托契约、审计包验证脚本和属性测试 |
| `/governance` | 0 | 0 | 1 | 治理契约 |
| `/tools` | 0 | 0 | 1 | 内置工具契约 |
| `/maintenance` | 1 | 1 | 1 | 旧检查点迁移、会话完整性及维护覆盖测试 |
| `/eval` | 0 | 0 | 3 | 评测脚本和单元测试 |
| `/attestError.js` | 0 | 0 | 0 | 兼容入口，新代码从顶层取 `AttestError` |
| `/package.json` | 0 | 0 | 0 | 包元数据，单独保留 |

8 个集成测试文件都还直接引用内部源码。它们能验证对应场景，但无法单独证明外部调用方按包名导入时可用。包外用例见[待办 5.6](OPTIMIZATION_BACKLOG.md)。
