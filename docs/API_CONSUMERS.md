# 公开入口的使用情况与迁移顺序

当前只有 `@attestkern/kernel` 顶层是稳定 SDK。子路径仍可使用，具体用途见 [API 文档](API.md)。

## 宿主接入

宿主示例已按[导入迁移对照表](API.md#导入迁移对照表)改用 `/embed` 和 `/maintenance`。工作台示例继续使用 `/workbench`。

架构负责人按 [ADR-004](adr/ADR-004-public-api-layering.md) 管理迁移。[宿主示例测试](../tests/contract/hostIntegrationExamples.test.ts)覆盖跨进程竞争、检查点还原和挂起恢复。[会话完整性测试](../tests/integration/sessionIntegrity.test.ts)保留旧租约调用，验证新旧调用互斥和失主通知。替代方案正式发布并公告弃用后保留一个完整的 minor 版本，期满复核调用方和包导出后才能删除旧入口。

[中断恢复契约](../tests/contract/interruptResume.test.ts)仅用顶层 SDK 创建两个内核实例，经 JSONL 存档恢复挂起请求。原有的事件配对、补录和命令校验断言保留在[单元测试](../tests/unit/interruptResume.test.ts)。[恢复集成测试](../tests/integration/resumeKernel.test.ts)和会话完整性测试从实现文件装配内部测试场景。`/runtime` 在这两份测试中只保留旧宿主租约互斥所需的 `AsyncFileLock`。

[身份委托契约](../tests/contract/delegationWiring.test.ts)从 `/receipts` 同时导入签发身份和委托链。旧的 `/adapters` 导入仍可使用。

[协议集成测试](../tests/integration/latestProtocolKernel.test.ts)从 `AgentResult` 取得挂起请求列表类型，[MCP 输入回路测试](../tests/contract/mcpTaskLoop.test.ts)从 `McpMrtrResumeBridge.resolve` 取得单条请求类型。两处均已迁离 `/contracts`。

[A2A 契约测试](../tests/contract/a2aProtocolContract.test.ts)从 `/embed` 导入协议方法、名片类型和验签类。集成测试用 `kernel.serveA2a()` 创建服务，从该方法的返回值推导句柄类型。旧入口保留兼容性覆盖，直接构造服务端的宿主仍可使用 `/protocols`。

## 扩展和测试代码

- **AG-UI**。`/agui` 采用具名导出。[事件映射](../tests/unit/aguiRedaction.test.ts)、[事件流](../tests/coverage/wave5/sweep/protocolsCodec.coverage.test.ts)和[协议一致性](../tests/unit/agUiConformanceVerifier.test.ts)测试与 HTTP 服务契约共用此入口。
- **协议兼容性**。`/protocols` 采用具名导出。[入口兼容测试](../tests/coverage/wave4/receipts-evolution/zero/rootEntries.zero.test.ts)核对与 `/mcp`、`/embed` 共用的导出，并通过旧入口构造 MCP 文本内容块。
- **适配器兼容性**。`/adapters` 采用具名导出。[模型注册测试](../tests/unit/modelAdapterRegistryInjection.test.ts)从该入口获取注册表工厂，验证查找规格、创建模型、实例隔离和重复标识拒绝。
- **运行时兼容性**。`/runtime` 采用具名导出。[旧子路径契约](../tests/contract/bplusRemainderWiring.test.ts)继续从此入口调用恢复守卫和可观测性字段归并器。[入口加载测试](../tests/coverage/wave2/assembly-memory/runtimePublic.coverage.test.ts)覆盖 `ServiceKeys` 和 `PermissionDeniedError`，并用 `BundledSource` 装配 `PluginRegistry`，验证离线查询命中和未命中。
- **记忆提取器**。[记忆目录工具契约](../tests/contract/memoryDirectoryTool.test.ts)从 `/tools` 的 `MemoryConsolidator` 构造参数推导提取器类型。`/contracts` 的导出均已具名，仍可直接导入 `MemoryExtractorPort`。
- **扩展 SPI 的范围**。注册工厂、规格和注册表查询属于候选扩展接口。配置装配器、内部贡献清单、默认注册表的构造细节留在实现层。独立的 `/extension` 尚未发布。宿主不应导入 `src/kernel/**` 或 `dist/**`。
- **测试替身**。保留示例实际使用的顶层 `MockModel`、`MemoryStorage`、`SilentEventPort`。仓内专用替身和 `tests/fixtures` 保持私有。当前没有 `/testing` 入口。演示用的 `AutoApproval` 和 `PassthroughSandbox` 不提供人工审核或系统隔离，原有组合检查继续生效。

## 仓内证据

[入口引用统计](modules/README.md#仓内入口引用)由 `npm run docs:modules` 按包名、源码和构建入口生成。下表列出各入口的用途与其他使用证据。

| 入口 | 其他证据与归属 |
| --- | --- |
| 顶层 | SDK 签名快照，README 和一致性脚本 |
| `/runtime` | 会话租约兼容、[旧子路径导出检查](../tests/contract/bplusRemainderWiring.test.ts)和[插件读包与装载契约](../tests/contract/pluginRuntime.test.ts) |
| `/adapters` | 模型注册单元测试和存量适配器导入 |
| `/contracts` | [旧入口兼容测试](../tests/unit/contractsPublic.test.ts)检查运行时导出和类型导入 |
| `/protocols` | [旧入口覆盖测试](../tests/coverage/wave4/receipts-evolution/zero/rootEntries.zero.test.ts)仍使用 |
| `/embed` | 嵌入配置、A2A 协议与名片验证、适配器组合检查、文件租约及工作流 |
| `/mcp` | MCP 任务、恢复和连接 |
| `/agui` | [AG-UI 服务契约](../tests/contract/aguiServeWiring.test.ts)覆盖 HTTP/SSE 和鉴权 |
| `/sandbox` | 代理认证和转发 |
| `/workbench` | 工作台及 Web 示例使用 `WorkbenchServer` |
| `/workbench-view` | `scripts/workbenchViewCheck.ts` 单独检查浏览器构建入口 |
| `/receipts` | 身份委托契约、审计包验证脚本和属性测试 |
| `/governance` | 治理契约 |
| `/tools` | 内置工具契约 |
| `/maintenance` | 旧检查点迁移、会话完整性及维护覆盖测试 |
| `/eval` | 评测脚本和单元测试 |
| `/attestError.js` | 兼容入口，新代码从顶层取 `AttestError` |
| `/package.json` | 包元数据，单独保留 |

集成测试仍有直接引用内部源码的情况。[包外契约测试](../tests/contract/sdkPackage.test.ts)在临时目录链接构建好的包，让独立 Node 进程按包名加载。统计按导入文件去重，未计入以下外部宿主。验收记录见[待办 5.6](OPTIMIZATION_BACKLOG.md)。

- [配置宿主](../tests/fixtures/sdk-consumer/config.mjs)只从 `@attestkern/kernel` 导入 SDK。
- [模型扩展宿主](../tests/fixtures/sdk-consumer/modelRegistry.mjs)还从 `@attestkern/kernel/adapters` 导入注册表工厂，验证重名失败后默认表不受影响。
- [回执宿主](../tests/fixtures/sdk-consumer/receipts.mjs)只从 `@attestkern/kernel/receipts` 导入签发与复核接口，验证 JSON 传递后的签名、链顺序和摘要。
- [安全拒绝宿主](../tests/fixtures/sdk-consumer/safety.mjs)从顶层 SDK 装配审批和沙箱，用记录调用的工具核对执行次数及 `tool_call` 与 `tool_result` 的配对，不启动真实命令。
