# 公开入口的使用情况与迁移顺序

当前只有 `@attestkern/kernel` 顶层是稳定 SDK。子路径仍可使用，具体用途见 [API 文档](API.md)。

## 旧入口复核

2026-12-24 按[导入迁移表](API.md#导入迁移对照表)逐组核对。**四个入口都继续保留。** 仓内宿主示例已迁走，包外测试模拟宿主接入，外部项目是否迁完仍需各使用方确认。

### 替代与弃用版本

下表的 `alpha.63` 指 `0.1.0-alpha.63`。2026-12-24 从 npm 官方仓库核对了 `mylong228` 所发 `@attestkern/kernel` 的版本记录和实包声明，`gitHead` 对应 `b22b2a58`。前五组共 19 个值和类型可通过该版公开入口使用或推导。该版 `/runtime` 未直接导出 `AsyncFileLock` 和 `CheckpointMeta`，两项单列为开发版兼容用法。

2026-12-24 `alpha.66` 已正式发布（标签 `v0.1.0-alpha.66` 指向 `1da48bdb`；registry 回读 `alpha` → `0.1.0-alpha.66`，`latest` → `0.1.0-alpha.63`）。[该版发布说明](../CHANGELOG.md)声明 A2A、`Ed25519AgentIdentity`、工作流、检查点和快照的旧导入，以及 `AsyncFileLock.reserveCreation`，随替代入口发布进入弃用期，保留一个完整的 minor 版本。前五组替代在 `alpha.63` 已可用，但尚无弃用公告。

| 旧导入或调用 | 替代入口 | 替代发布版本 | 弃用公告版本 | 最早移除版本 |
| --- | --- | --- | --- | --- |
| `/adapters` 的 `JsonlStorage`、`MemoryStorage`、`MockModel`、`SilentEventPort` | 顶层同名类 | alpha.63 | 未公告 | 未定 |
| `/contracts` 的 `AttestError`、`ModelPort`、`ToolPort`、`ApprovalPort`、`StoragePort` | 顶层同名导出 | alpha.63 | 未公告 | 未定 |
| `/contracts` 的 `PendingRequest`、`MemoryExtractorPort`、`McpInputRequest` | 分别从顶层 `AgentResult`、`ResolvedConfig` 和 `/mcp` 的 `McpMrtrResumeBridge.resolve` 推导 | alpha.63 | 未公告 | 未定 |
| `/contracts` 的 `McpTaskRecord` 和 `/protocols` 的 `McpTaskLoop`、`McpMrtrResumeBridge` | `/mcp` | alpha.63 | 未公告 | 未定 |
| `/protocols` 的 `McpProtocol`、`McpApprovalInputHandler`、`McpAskUserInputHandler`、`McpCompositeInputHandler` | `/mcp` | alpha.63 | 未公告 | 未定 |
| `/protocols` 的 `A2aProtocol`、`A2aCardVerifier`、`A2aAgentCard` | `/embed` | alpha.66 | alpha.66 | 未定 |
| `/adapters` 的 `Ed25519AgentIdentity` | `/receipts` | alpha.66 | alpha.66 | 未定 |
| 开发版 `/runtime` 的 `AsyncFileLock.reserveCreation` | `/embed` 的 `FileSessionLease`，沿用原路径 | alpha.66 | alpha.66 | 未定 |
| `/runtime` 的 `WorkflowRunner`、`WorkflowRunnerOptions`、`WorkflowStepBinding` | `/embed` | alpha.66 | alpha.66 | 未定 |
| `/runtime` 的 `CheckpointManager` 和 `/adapters` 的 `GitWorkspaceSnapshot` | `/maintenance` | alpha.66 | alpha.66 | 未定 |
| 开发版 `/runtime` 的 `CheckpointMeta` | `/maintenance` 的 `CheckpointMeta` | alpha.66 | alpha.66 | 未定 |

架构与接口维护者从替代发布和弃用公告两者中较晚的版本起，保留一个完整的 minor 版本。A2A、身份、工作流、检查点/快照与租约兼容用法的替代和公告均在 `alpha.66` 生效，计时从该版开始；若均在 0.1 系列生效，至少保留整个 0.2 系列，在 0.3 系列再评估。前五组的已发布替代可在 `alpha.63` 使用，但尚无弃用公告，暂未开始计时。期满后逐组核对实际使用方、打包导出、稳定签名和包外用例，再决定移除版本。移除计划需列出破坏性变更与继续保留的接口。

### 仍需保留的能力

| 入口 | 消费者与保留条件 |
| --- | --- |
| `/runtime` | [旧构造器测试](../tests/unit/stepFinalizeTools.test.ts)仍单参数调用 `StepRunner`。内核[回合装配](../src/kernel/composition/agentStepAssembler.ts)已用三参数，宿主执行整项任务可走顶层 SDK。单步调用没有等价的公开替代或弃用公告，继续保留[转换](../src/kernel/composition/legacyStepBindings.ts)。限额解析、插件管理、进程诊断、恢复守卫和字段归并也有存量使用。 |
| `/adapters` | [模型扩展](../tests/fixtures/sdk-consumer/modelRegistry.mjs)仍使用 `createModelAdapterRegistry` 和模型规格。独立 `/extension` 尚为提案。 |
| `/contracts` | [契约兼容测试](../tests/unit/contractsPublic.test.ts)仍验证原有值与类型导出。仅上表的类型已核对替代，其他具名类型需单独确认。 |
| `/protocols` | [ACP 标准流集成](../tests/integration/acpStdioKernel.test.ts)仍使用 `AcpServer`、`AcpStdioTransport`、`AgentAcpSession`。直接构造 `McpServer`、`A2aHttpServer` 或使用 `A2aServerOptions`、`A2aTask` 的宿主也保留原入口。 |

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

- [迁移宿主](../tests/fixtures/sdk-consumer/legacyEntries.mts)从构建产物检查上表的具名类型、推导类型和旧单参数构造签名。独立进程核对同名类，并通过两个工作流入口执行未绑定的默认步骤。旧租约与新租约的互斥另见[会话完整性测试](../tests/integration/sessionIntegrity.test.ts)。
- [配置宿主](../tests/fixtures/sdk-consumer/config.mjs)只从 `@attestkern/kernel` 导入 SDK。
- [限额契约](../tests/fixtures/sdk-consumer/hostLimits.mjs)从顶层 SDK 取得显式配置，另从 `/runtime` 导入 `runtimeLimits` 核对 HTTP 与预览限额的优先级和边界。旧入口退役前需要覆盖该解析能力的替代入口。
- [模型扩展宿主](../tests/fixtures/sdk-consumer/modelRegistry.mjs)还从 `@attestkern/kernel/adapters` 导入注册表工厂，验证重名失败后默认表不受影响。
- [回执宿主](../tests/fixtures/sdk-consumer/receipts.mjs)只从 `@attestkern/kernel/receipts` 导入签发与复核接口，验证 JSON 传递后的签名、链顺序和摘要。
- [安全拒绝宿主](../tests/fixtures/sdk-consumer/safety.mjs)从顶层 SDK 装配审批和沙箱，用记录调用的工具核对执行次数及 `tool_call` 与 `tool_result` 的配对，不启动真实命令。
- [问答协议宿主](../tests/fixtures/sdk-consumer/askProtocol.mjs)从 `/runtime` 取得插件管理器和权限门禁，使用顶层 SDK 启动任务。

## 三项扩展演练

下表按每项演练需要的实现和测试文件计数。模型和协议共用[包外测试入口](../tests/contract/sdkPackage.test.ts)，合计四个不同的文件、五个测试。文档、生成的引用统计和既有装配设施不计入扩展文件数。

| 演练 | 文件及数量 | 测试数 | 核心改动 | 中央配置或注册表改动 | 新增公开导出 |
| --- | --- | ---: | ---: | ---: | ---: |
| 模型提供方 | 2 个，[modelRegistry.mjs](../tests/fixtures/sdk-consumer/modelRegistry.mjs) 与包外测试入口 | 1 | 0 | 0 | 0 |
| 目录工具包 | 1 个，[toolPackageExtension.test.ts](../tests/integration/toolPackageExtension.test.ts) | 3 | 0 | 0 | 0 |
| 问答协议 | 2 个，[askProtocol.mjs](../tests/fixtures/sdk-consumer/askProtocol.mjs) 与包外测试入口 | 1 | 0 | 0 | 0 |

提交扩展时，从下面选一项填入[合并请求模板](../.github/pull_request_template.md)，把示例标识、安装点和用例换成本次实际值。按上表列出文件与测试数。若涉及核心、中央配置、注册表或公开入口，附上具体差异并按[模块变更评审](CONVERGENCE.md#模块变更评审)说明原因。

三例都由宿主显式传入依赖，没有新增部署或运维配置。新扩展确需可调参数时，在所属模块的[配置切片](CONFIG_OWNERSHIP.md)中记录字段、默认值、校验、来源和消费点，补缺省、覆盖及拒绝测试。协议方法名、工具参数和模型标识按各自契约定义。

以下命令均在仓库根目录运行。包外测试使用当前构建产物，首次运行或源码变更后先运行 `npm run build`。

### 模型提供方示例

- **入口与配置**。参考 [`sdk-probe`](../tests/fixtures/sdk-consumer/modelRegistry.mjs)，以 `id` 和 `create` 描述提供方。宿主传入模型名 `probe-model`，工厂返回带 `generate` 的模型。示例只返回固定文本，不需要密钥或网络。
- **安装**。宿主从 `/adapters` 导入 `createModelAdapterRegistry`，单独建立含本项的注册表。用标识查到工厂，将创建的模型传入 `AttestKernel.create` 的 `model` 参数。模型接入维护者复核工厂，宿主核对调用和关闭。
- **契约**。缺工厂、与内置项或同批扩展重名时均拒绝。失败后已有和新建默认表都不含扩展，单独重试成功。修改原描述对象不改变已注册的工厂。危险的审批与沙箱组合仍被拒绝。正常任务返回 `ok`，最后关闭内核。
- **单独复测**。运行 `npm test -- tests/contract/sdkPackage.test.ts -t "注册重名模型"`，应命中 1 项。

### 工具包示例

- **入口与配置**。参考 [`CatalogPackage`](../tests/integration/toolPackageExtension.test.ts)，包名 `probe-catalog`，工具名 `probe_catalog_lookup`。宿主注入查询端口，参数只要求字符串 `sku`。工具包维护者复核业务处理，权限策略交给宿主。
- **安装**。仓内由 `ToolPackage.install` 向 `ToolRegistryPort` 注册定义和处理器。用 `ToolPackageInstaller` 安装后把 `ToolPort` 传给 `config.tools`。安装器是仓内实现。包外宿主只交付工具端口，无需深层导入，也不把工具加入免审批清单。
- **契约**。拒绝缺端口、重复包名、同名工具和非字符串货号。失败后可在同一注册表重试。审批允许时只查询一次，拒绝时零次。两条路径都要按同一调用标识记录一对 `tool_call` 和 `tool_result`，最后关闭内核。
- **单独复测**。运行 `npm test -- tests/integration/toolPackageExtension.test.ts -t "扩展工具包"`，应命中 3 项。

### 协议示例

- **入口与配置**。参考 [`AskProtocol`](../tests/fixtures/sdk-consumer/askProtocol.mjs)，只向协议注入 `AgentPort.runTask`。方法 `probe.v1.ask` 只接受一个非空字符串字段 `prompt`，返回 `sessionId` 与 `answer`。这是进程内 RPC，无网络监听。
- **安装**。宿主通过 `/runtime` 的插件管理器授予 `rpc.register`，由插件在 `apply` 中调用 `context.registerRpc`。扩展维护者核对权限与卸载，宿主维护者核对任务端口。调用方不能指定工作区、审批策略或已有会话。
- **契约**。缺权限或任务端口时不留下方法。拒绝重复注册、空白请求、错误类型及附带审批参数的请求。非法请求零次调用模型，合法请求只调用一次。卸载后方法不可查，最后释放插件并关闭内核。
- **单独复测**。运行 `npm test -- tests/contract/sdkPackage.test.ts -t "包外问答协议"`，应命中 1 项。

### 合并复测

下列命令应命中上表的全部 5 项。

```sh
npm test -- tests/integration/toolPackageExtension.test.ts tests/contract/sdkPackage.test.ts -t "扩展工具包|注册重名模型|包外问答协议"
```
