# 配置字段归属与读取路径

对应[优化待办 1.1 至 1.9](OPTIMIZATION_BACKLOG.md)与[优化方案第 9.3 节](../ARCHITECTURE_OPTIMIZATION_PLAN_2026-12.md)。这里记录当前实现，默认值仍以链接中的代码和数据文件为准。查某项时可直接搜索字段名或完整环境键。

| 范围 | 当前数量 | 如何核对 |
| --- | --- | --- |
| [用户字段](#用户字段) | 110 | [AttestConfig](../src/contracts/ports/config/attestConfig.ts) 的直接成员 |
| [派生字段](#派生字段) | 21 | [ResolvedConfig](../src/contracts/ports/config/resolvedConfig.ts) 新增成员，继承项不重复计数 |
| [文件配置](#文件配置) | 55 | 与用户字段同名 40 项，文件独有 15 项。[读写器](../src/kernel/config/configFileCodec.ts)覆盖全部 55 项 |
| [环境键与运行时开关](#环境键与运行时开关) | 99 + 20 + 14 | [ENV](../src/contracts/ports/config/envName.ts) 登记 99 项，限额数据另列 20 项，源码另有 14 个固定名称。含内部传输和仅声明的键 |
| [默认文件](#默认文件) | 36 | 递归统计 defaults 下的 JSON，包含文案、语料、测试和门禁数据 |

**阅读约定**

- A 为部署、秘密、外部依赖和注入端口，B 为可调行为，C 为协议、领域约束和运行时派生状态，D 为展示内容。按顶层字段主要用途归类。复合对象里涉及的凭据仍按 A 处理。派生对象只标职责，不开放文件写入。
- 启动指配置与组合层，核心指 runtime-core，模型指 model-access，上下文指 context-memory，工具指 tools，安全指 policy-safety，存储指 persistence，审计指 audit-receipts，扩展指 extensions-autonomy，宿主指 protocols-host，观测、运维与评估指 evaluation-ops。
- `>` 表示左边优先。宿主指 [AttestKernel 的装配入口](../src/kernel/bootstrap/attestKernelAssembler.ts)，config 指传入的 SDK 配置。一般按显式输入、[ConfigFactory](../src/kernel/config/configFactory.ts) 与[各装配器](../src/kernel/config/configBuilder.ts)的取值、末端默认值依次查找。特殊分支写在对应行。
- 文件列为分组名，完整保存路径是 `分组.字段`。横线表示无同名文件键。消费点列给出实际执行行为或作出装配决定的位置。相关测试列是回归入口，标为“间接”的入口仅涉及相关功能，在测试中未检出完整字段名。字段名出现也不代表已覆盖非法输入与优先级。
- 下文未另标的字段均保留原名。SDK 的 B 类字段按[切片对应关系](#切片对应关系)查找。A、C、D 沿用端口、领域类型或资源。尚未确认实际使用者的项见[保留范围与移除条件](#保留范围与移除条件)。宿主限额与包外调用核对见[内核限额契约](#内核限额契约)。

## 字段复核基线

[当前生成表](API.md)包含 110 个用户字段、21 个派生字段。旧基线包括已移除的 `ResolvedConfig.crispr`。另有 15 个文件独有字段。映射到用户字段的 40 个文件键只在用户列计一次。启动项归组合层，宿主项归协议宿主，成本控制由模型访问与组合层按[装配清单](../src/kernel/composition/moduleManifest.ts)绑定。

[消费检查](../scripts/configConsumerCheck.ts)覆盖 87 个不同的切片字段名，含关联的文件键。这个数字不能与顶层配置直接相减。字段、文件分组、环境和默认文件的一致性另由[归属检查](../scripts/configOwnershipCheck.ts)核对。用户字段 `unconfiguredModel`、`spillMaxInlineBytes`、`subagentMaxSteps`、`memoryConsolidateMaxFacts` 及文件独有的 `storageAdapter` 已有[直接测试](../tests/unit/config/configConsumers.test.ts)，分别检查占位模型、工具结果外溢、子任务步数、记忆条数和存储选项。只确认解析、未确认运行时读取的项目见[保留范围与移除条件](#保留范围与移除条件)。

### SDK 可调字段的复核范围

CR-2 最初列出的 65 项已逐项复核，剩余 0 项。其中 64 项是可调配置，全部进入[配置切片](#切片对应关系)。另一项 `runtimeTelemetry` 接收宿主提供的服务，按注入端口归入 A 类。控制开关是宿主参数 `telemetry`。

| 最后 4 项 | 归属 | 核对结果 |
| --- | --- | --- |
| `reasoning` | 模型 B | SDK 与文件共用端口声明的档位。文件沿用 `model` 分组，环境键为 `ATTESTKERN_REASONING` |
| `modelRouter` | 模型 B | 文件与快照共用路由规则。完整校验拒绝未知策略、空候选、无效适配器与非法定价。受限工作区仍过滤路由 |
| `routePricing` | 模型 B | 只接受宿主传入的每百万 token 单价。路由条目另兼容成对的每千 token 单价，换算后用于计费 |
| `runtimeTelemetry` | 观测 A | [端口检查](../src/kernel/config/runtimeTelemetryGuard.ts)核对 `record`、`read`、`verify`，保留原实例。宿主显式关闭时停用，省略时沿用配置端口 |

## 用户字段

### 启动、端口与模型选择

| 字段 | 归属 | 文件组 | 默认与优先级 | 消费点 | 相关测试 |
| --- | --- | --- | --- | --- | --- |
| `workspaceRoot` | 启动 A | — | 宿主工作区 > config > cwd，解析绝对路径 | [memoryStackAssembler](../src/kernel/config/memoryStackAssembler.ts) 限制记忆与密钥文件的位置 | [configPathAndLoad](../tests/unit/configPathAndLoad.test.ts) |
| `maxSteps` | 核心 B | `agent` | 宿主步数 > config（含文件值）> ATTESTKERN_MAX_STEPS > 0，0 不限。子任务另设上限 | [turnPolicy](../src/kernel/core/turn/turnPolicy.ts) 设定本轮步数上限 | [configLayering](../tests/unit/configLayering.test.ts) |
| `turnTokenBudget` | 核心 B | — | 正的显式值优先，其次运行开关，缺省 0 不限 | [agentLimits](../src/kernel/core/agentLimits.ts) 决定硬限和软限基数 | [turnTokenBudget](../tests/unit/turnTokenBudget.test.ts) |
| `toolCallTimeoutMs` | 工具 B | — | toolExecution 缺省 600000 ms，0 关闭，最大 2147483647，非法值启动拒绝 | [toolExecutionGuard](../src/kernel/core/loop/toolExecutionGuard.ts) 单次工具调用超时控制 | [runtimePortFailures](../tests/contract/runtimePortFailures.test.ts) |
| `model` | 模型 A | `model` | 路由存在时覆盖单模型，否则宿主 > config > MockModel。文件同名值是模型名 | [configBuilder](../src/kernel/config/configBuilder.ts) 选择内层模型，再装重试、熔断和预算 | [modelRouterUnconfigured](../tests/unit/modelRouterUnconfigured.test.ts) |
| `fallbackModel` | 模型 A | — | 无备用端口。显式注入时按路由条目规则校验能力和窗口 | [configBuilder](../src/kernel/config/configBuilder.ts) 接入共享账本，[stepRunner](../src/kernel/core/stepRunner.ts) 在未投递增量的过载场景切换 | [agentLoopAudit](../tests/unit/agentLoopAudit.test.ts)、[routingBudgetEvidence](../tests/unit/routingBudgetEvidence.test.ts) |
| `unconfiguredModel` | 模型 A | — | 缺凭据时用指定工厂，未注入沿用路由建模错误处理 | [configBuilder](../src/kernel/config/configBuilder.ts) 构造缺凭据的模型占位端口 | [modelRouterUnconfigured](../tests/unit/modelRouterUnconfigured.test.ts)、[configConsumers](../tests/unit/config/configConsumers.test.ts) |
| `storage` | 存储 A | — | 宿主 > config > MemoryStorage，文件存储类型不等于端口 | [eventPersister](../src/kernel/core/loop/eventPersister.ts) 按后端能力追加或保存事件 | [attestKernelAssembler.coverage](../tests/coverage/wave4/receipts-evolution/attestKernelAssembler.coverage.test.ts) |
| `approvals` | 安全 A | — | 宿主 > config，和 permission 互斥，均未给则 DenyApproval | [toolGate](../src/kernel/core/toolGate.ts) 执行审批判定 | [runtimePortFailures](../tests/contract/runtimePortFailures.test.ts) |
| `riskAcknowledgement` | 安全 C | — | 宿主声明优先，不自动确认危险组合 | [corePortsAssembler](../src/kernel/config/corePortsAssembler.ts) → [adapterCombinationGuard](../src/kernel/security/adapterCombinationGuard.ts) 拦截未经确认的审批与沙箱组合 | [configResidual.coverage](../tests/coverage/wave7/protocols/configResidual.coverage.test.ts) |
| `reasoning` | 模型 B | `model` | 未设不强制指定推理档，跟随模型能力 | [agent](../src/kernel/core/agent.ts) 形成回合推理配置 | [configFileCodec](../tests/unit/configFileCodec.test.ts) |
| `sandbox` | 安全 A | `sandbox` | 宿主 > config > 平台探测。无可用隔离时禁命令，严格模式拒绝启动 | [corePortsAssembler](../src/kernel/config/corePortsAssembler.ts) 选择平台后端并校验组合 | [sandboxFailClosed](../tests/unit/sandboxFailClosed.test.ts) |
| `events` | 审计 A | — | 直接装配缺省 ConsoleEventPort，宿主可叠加事件分发、回执与遥测 | [attestKernelAssembler](../src/kernel/bootstrap/attestKernelAssembler.ts) 组装宿主事件输出和回执观察者 | [attestKernelAssembler.coverage](../tests/coverage/wave4/receipts-evolution/attestKernelAssembler.coverage.test.ts) |
| `tools` | 工具 A | — | 自定义端口优先，未传则装配内建注册表。自定义分支绕过插件装配 | [toolStackAssembler](../src/kernel/config/toolStackAssembler.ts) 决定实际执行端口与能力元数据 | [runtimePortFailures](../tests/contract/runtimePortFailures.test.ts) |
| `mcpServers` | 宿主 A | `mcp` | 宿主清单优先，否则 config。未配置不主动连接 | [mcpServersBridge](../src/protocols/mcpBridge/mcpServersBridge.ts) 按服务器定义建立工具桥接 | [mcpServersWiring](../tests/contract/mcpServersWiring.test.ts) |
| `extraTools` | 工具 A | — | 缺省无扩展，仅内建注册表路径用 | [toolStackAssembler](../src/kernel/config/toolStackAssembler.ts) 合并附加工具与能力元数据工具 | [configToolRegistry.coverage](../tests/coverage/wave2/assembly-memory/configToolRegistry.coverage.test.ts) |

### 压缩、外溢与子任务

| 字段 | 归属 | 文件组 | 默认与优先级 | 消费点 | 相关测试 |
| --- | --- | --- | --- | --- | --- |
| `compactionMaxTokens` | 上下文 B | — | 8000，压缩阈值还受窗口约束 | [agentCompactor](../src/kernel/composition/agentCompactor.ts) 设置上下文压缩预算 | [compactionDeterminism](../tests/contract/compactionDeterminism.test.ts) |
| `compactionKeepRecent` | 上下文 B | — | 6 | [agentCompactor](../src/kernel/composition/agentCompactor.ts) 保留尾部消息 | [compactionDeterminism](../tests/contract/compactionDeterminism.test.ts) |
| `compactionDeterministicShrink` | 上下文 B | — | true | [agentCompactor](../src/kernel/composition/agentCompactor.ts) 选择确定性缩短策略 | [coreMisc.coverage](../tests/coverage/wave6/core/coreMisc.coverage.test.ts) |
| `nativeTokenAccounting` | 上下文 B | — | 显式布尔 > 同名环境开关 > 关闭 | [agentCompactor](../src/kernel/composition/agentCompactor.ts) 选择原生计数路径 | [coreMisc.coverage](../tests/coverage/wave6/core/coreMisc.coverage.test.ts) |
| `spill` | 存储 A | — | 外部端口 > 按适配器创建 | [toolResultSpiller](../src/kernel/context/toolResultSpiller.ts) 保存超长工具结果 | [configToolRegistryLateBinding](../tests/unit/configToolRegistryLateBinding.test.ts) |
| `spillAdapter` | 存储 B | — | 显式 memory 用内存，否则 FileSpill。已注入 spill 时无效 | [configBuilder](../src/kernel/config/configBuilder.ts) 创建外溢存储 | [providerPresetsBudgetConfig.coverage](../tests/coverage/wave5/receipts-config/providerPresetsBudgetConfig.coverage.test.ts) |
| `spillDir` | 存储 A | — | 文件适配器使用工作区下 .attestkern/spill | [configBuilder](../src/kernel/config/configBuilder.ts) 决定外溢文件目录 | [providerPresetsBudgetConfig.coverage](../tests/coverage/wave5/receipts-config/providerPresetsBudgetConfig.coverage.test.ts) |
| `spillMaxInlineBytes` | 工具 B | — | 16384 字节。两项均未设时 read_file 特例 49152 | [corePortsAssembler](../src/kernel/config/corePortsAssembler.ts) 创建 ToolResultSpiller 的内联阈值 | [toolResultSpillerFailureSemantics](../tests/unit/toolResultSpillerFailureSemantics.test.ts)、[configConsumers](../tests/unit/config/configConsumers.test.ts) |
| `spillPreviewBytes` | 工具 B | — | 2048 字节。两项均未设时 read_file 特例 8192，另检查预览上限 | [corePortsAssembler](../src/kernel/config/corePortsAssembler.ts) 配置外溢结果预览长度 | [stackResidual.coverage](../tests/coverage/wave5/receipts-config/stackResidual.coverage.test.ts) |
| `spillMaxFiles` | 存储 B | — | FileSpill 的 DEFAULT_SPILL_MAX_FILES 为 512 | [configBuilder](../src/kernel/config/configBuilder.ts) → [fileSpill](../src/kernel/adapters/spill/fileSpill.ts) 限制保留文件数 | [providerPresetsBudgetConfig.coverage](../tests/coverage/wave5/receipts-config/providerPresetsBudgetConfig.coverage.test.ts) |
| `workers` | 扩展 A | — | 未注入不注册 delegate | [toolStackAssembler](../src/kernel/config/toolStackAssembler.ts) → [agentTools](../src/kernel/composition/tools/agentTools.ts) 决定委派工具可用性 | [configToolRegistry.coverage](../tests/coverage/wave2/assembly-memory/configToolRegistry.coverage.test.ts) |
| `subagentMaxDepth` | 扩展 B | — | subagentTypes 默认 2 | [configBuilder](../src/kernel/config/configBuilder.ts) → [subagentOrchestrator](../src/kernel/subagent/subagentOrchestrator.ts) 限制委派深度 | [providerPresetsBudgetConfig.coverage](../tests/coverage/wave5/receipts-config/providerPresetsBudgetConfig.coverage.test.ts) |
| `subagentConcurrency` | 扩展 B | — | subagentTypes 默认 16 | [configBuilder](../src/kernel/config/configBuilder.ts) → [subagentOrchestrator](../src/kernel/subagent/subagentOrchestrator.ts) 限制子任务并发 | [subagentOrchestrator.coverage](../tests/coverage/wave2/protocols-derive/subagentOrchestrator.coverage.test.ts) |
| `subagentMaxSteps` | 扩展 B | — | subagentTypes 默认 200，与主任务 maxSteps 分开 | [configBuilder](../src/kernel/config/configBuilder.ts) → [subagentOrchestrator](../src/kernel/subagent/subagentOrchestrator.ts) 决定子任务步数 | [subagentIsolationWiring](../tests/unit/subagentIsolationWiring.test.ts)、[configConsumers](../tests/unit/config/configConsumers.test.ts) |
| `subagentTree` | 扩展 A | — | 优先外部任务树，否则编排器创建 | [configBuilder](../src/kernel/config/configBuilder.ts) → [subagentOrchestrator](../src/kernel/subagent/subagentOrchestrator.ts) 记录子会话状态 | [subagentTree](../tests/unit/subagentTree.test.ts) |

### 工具与审批

| 字段 | 归属 | 文件组 | 默认与优先级 | 消费点 | 相关测试 |
| --- | --- | --- | --- | --- | --- |
| `fragments` | 上下文 D | — | 无调用方附加片段，保留内建提示 | [stepContextBuilder](../src/kernel/context/stepContextBuilder.ts) 构造上下文片段 | [stepFinalizeTools](../tests/unit/stepFinalizeTools.test.ts) |
| `native` | 工具 B | — | 未显式启用不走原生工具后端 | [runtime](../src/kernel/composition/runtime.ts) 决定是否创建原生后端 | [compositionDisposeRepoMap](../tests/unit/compositionDisposeRepoMap.test.ts) |
| `planMode` | 安全 B | — | false | [toolGate](../src/kernel/core/toolGate.ts) 按计划状态限制写操作 | [embedOneCall](../tests/contract/embedOneCall.test.ts) |
| `userResponder` | 宿主 A | — | 显式端口 > 已启用的工作台 > 按 TTY 选 Console 或 Default | [toolStackAssembler](../src/kernel/config/toolStackAssembler.ts) → [askUserTool](../src/kernel/adapters/tool/plan/askUserTool.ts) 获取用户答复 | [cancellationPropagation](../tests/contract/cancellationPropagation.test.ts) |
| `todo` | 工具 A | — | MemoryTodo | [agentTools](../src/kernel/composition/tools/agentTools.ts) 提供待办读写工具 | [configToolRegistry.coverage](../tests/coverage/wave8/core/configToolRegistry.coverage.test.ts) |
| `plan` | 工具 A | — | MemoryPlan | [agentTools](../src/kernel/composition/tools/agentTools.ts) 提供计划和审批工具 | [planToolFamily.coverage](../tests/coverage/wave5/tools/planToolFamily.coverage.test.ts) |
| `deferredTools` | 工具 B | — | 仅传入非空清单时调用 markDeferred | [toolStackAssembler](../src/kernel/config/toolStackAssembler.ts) → [builtinTools](../src/kernel/composition/tools/builtinTools.ts) 确定延迟暴露的工具 | [configToolRegistry.coverage](../tests/coverage/wave2/assembly-memory/configToolRegistry.coverage.test.ts) |
| `retrieval` | 上下文 A | — | Bm25MemoryIndex | [retrievalContextSupply](../src/kernel/context/retrievalContextSupply.ts) 按查询检索候选内容 | [bm25MemoryIndexIdempotent](../tests/unit/bm25MemoryIndexIdempotent.test.ts) |
| `escalation` | 安全 A | `approval` | 缺省 DenyEscalation，文件同名值是策略名 | [executionTools](../src/kernel/composition/tools/executionTools.ts) 配置提权请求的裁决端口 | [approvalTimeout](../tests/unit/approvalTimeout.test.ts) |
| `elevatedSandbox` | 安全 A | `sandbox` | 未注入使用 FAIL_CLOSED_ELEVATED_SANDBOX | [corePortsAssembler](../src/kernel/config/corePortsAssembler.ts) 阻止无提权沙箱时放行 | [approvalTimeout](../tests/unit/approvalTimeout.test.ts) |
| `approvalCache` | 安全 B | — | 只有 true 才包装审批端口 | [configBuilder](../src/kernel/config/configBuilder.ts) 决定是否使用 CachedApproval | [adapterCombinationGuard](../tests/contract/adapterCombinationGuard.test.ts) |
| `approvalCacheMaxEntries` | 安全 B | — | 仅启用缓存时有效，CachedApproval 默认 256 | [configBuilder](../src/kernel/config/configBuilder.ts) → [cachedApproval](../src/kernel/adapters/approval/cachedApproval.ts) 限制审批缓存条数 | [providerPresetsBudgetConfig.coverage](../tests/coverage/wave5/receipts-config/providerPresetsBudgetConfig.coverage.test.ts) |
| `permission` | 安全 B | `approval` | 和 approvals 互斥。提供时内置规则在前，缺省裁决 deny | [configBuilder](../src/kernel/config/configBuilder.ts) 生成 RuleApproval | [permissionApprovalWiring](../tests/unit/permissionApprovalWiring.test.ts) |
| `approvalSuspend` | 安全 B | `approval` | 显式值 > 环境值 1 > 普通路径。AskUserTool 读取调用上下文中的结果 | [approvalSuspendPolicy](../src/kernel/core/approvalSuspendPolicy.ts) 决定是否暂停等待审批 | [interruptResume](../tests/contract/interruptResume.test.ts) |

### 模型路由、重试与熔断

| 字段 | 归属 | 文件组 | 默认与优先级 | 消费点 | 相关测试 |
| --- | --- | --- | --- | --- | --- |
| `modelRouter` | 模型 B | `model` | 无路由用单模型。有路由时优先，候选可引用预设 | [configBuilder](../src/kernel/config/configBuilder.ts) 创建路由与候选适配器 | [modelRouterByTask](../tests/unit/modelRouterByTask.test.ts) |
| `providerPresets` | 模型 A | `model` | 自定义厂商清单参与预设查找，内建来自 providers.json | [configBuilder](../src/kernel/config/configBuilder.ts) 解析供应商、适配器和凭据来源 | [routePricingDefaults](../tests/unit/routePricingDefaults.test.ts) |
| `modelRetry` | 模型 B | `model` | modelAccess.retryEnabled = true | [modelAccessProjection](../src/kernel/config/slices/modelAccessProjection.ts) → [configBuilder](../src/kernel/config/configBuilder.ts) 是否装配 RetryingModel | [modelAccessSlice](../tests/unit/config/modelAccessSlice.test.ts) |
| `modelRetryMaxAttempts` | 模型 B | `model` | modelAccess.maxAttempts = 3，含首次请求 | [modelAccessProjection](../src/kernel/config/slices/modelAccessProjection.ts) → [retryingModel](../src/kernel/adapters/model/retryingModel.ts) 限制物理尝试次数 | [modelAccessSlice](../tests/unit/config/modelAccessSlice.test.ts) |
| `modelRetryBaseDelayMs` | 模型 B | `model` | modelAccess.baseDelayMs = 500，不得大于 maxDelayMs | [modelAccessProjection](../src/kernel/config/slices/modelAccessProjection.ts) → [retryingModel](../src/kernel/adapters/model/retryingModel.ts) 计算首次退避时间 | [modelAccessSlice](../tests/unit/config/modelAccessSlice.test.ts) |
| `modelCircuitBreaker` | 模型 B | `model` | modelAccess.circuitEnabled = true | [modelAccessProjection](../src/kernel/config/slices/modelAccessProjection.ts) → [configBuilder](../src/kernel/config/configBuilder.ts) 是否装配 CircuitBreakingModel | [modelAccessSlice](../tests/unit/config/modelAccessSlice.test.ts) |
| `modelCircuitBreakerThreshold` | 模型 B | `model` | modelAccess.failureThreshold = 5 | [modelAccessProjection](../src/kernel/config/slices/modelAccessProjection.ts) → [circuitBreaker](../src/kernel/util/concurrency/circuitBreaker.ts) 累计失败触发熔断 | [modelAccessSlice](../tests/unit/config/modelAccessSlice.test.ts) |
| `modelCircuitBreakerOpenMs` | 模型 B | `model` | modelAccess.openMs = 30000 | [modelAccessProjection](../src/kernel/config/slices/modelAccessProjection.ts) → [circuitBreaker](../src/kernel/util/concurrency/circuitBreaker.ts) 决定熔断后何时试探 | [modelAccessSlice](../tests/unit/config/modelAccessSlice.test.ts) |

### 身份、审计与委派

| 字段 | 归属 | 文件组 | 默认与优先级 | 消费点 | 相关测试 |
| --- | --- | --- | --- | --- | --- |
| `agentIdentity` | 安全 A | — | 未配置不创建签名身份 | [configBuilder](../src/kernel/config/configBuilder.ts) 构造身份签名与验签端口 | [providerPresetsBudgetConfig.coverage](../tests/coverage/wave5/receipts-config/providerPresetsBudgetConfig.coverage.test.ts) |
| `turnDiff` | 工具 B | — | 除显式 false 外开启 | [corePortsAssembler](../src/kernel/config/corePortsAssembler.ts) 决定是否创建变更跟踪器与钩子 | [turnDiffReset](../tests/unit/turnDiffReset.test.ts) |
| `auditRecords` | 审计 B | — | AttestKernel 缺省 true，直接核心路径按显式 true 判断 | [toolCallAuditTrail](../src/kernel/core/loop/toolCallAuditTrail.ts) 按开关启用工具审计 | [auditWiring](../tests/contract/auditWiring.test.ts) |
| `auditPrincipal` | 审计 A | — | 未提供标记主体缺失 | [toolCallAuditTrail](../src/kernel/core/loop/toolCallAuditTrail.ts) 写入工具审计的主体信息 | [auditWiring](../tests/contract/auditWiring.test.ts) |
| `ctaMode` | 安全 B | — | AttestKernel 缺省 shadow，未指定时由装配层设为 off | [agentStepAssembler](../src/kernel/composition/agentStepAssembler.ts) 确定上下文隔离裁决模式 | [auditWiring](../tests/contract/auditWiring.test.ts) |
| `ctaStepUp` | 安全 A | — | 无外部升级回执。强制模式不得代为批准 | [agentStepAssembler](../src/kernel/composition/agentStepAssembler.ts) 为隔离裁决提供升级凭据 | [auditWiring](../tests/contract/auditWiring.test.ts) |
| `effectJournal` | 审计 B | — | AttestKernel 缺省 true，核心按显式 true 启用 | [agent](../src/kernel/core/agent.ts) 启用副作用记录与恢复 | [configOrphansWiring](../tests/unit/configOrphansWiring.test.ts) |
| `mcpTasks` | 宿主 A | — | 未注入不声明任务能力 | [attestKernelAssembler](../src/kernel/bootstrap/attestKernelAssembler.ts) 向 MCP 服务提供任务端口 | [attestKernelAssembler.coverage](../tests/coverage/wave4/receipts-evolution/attestKernelAssembler.coverage.test.ts) |
| `mcpCta` | 宿主 A | — | 无额外 CTA 端口 | [attestKernelAssembler](../src/kernel/bootstrap/attestKernelAssembler.ts) 向 MCP 服务提供隔离校验器 | [attestKernelAssembler.coverage](../tests/coverage/wave4/receipts-evolution/attestKernelAssembler.coverage.test.ts) |
| `delegation` | 安全 C | — | 无父级令牌。提供时额外收窄授权 | [stepToolExecutor](../src/kernel/core/stepToolExecutor.ts) → [stepDelegationGate](../src/kernel/core/loop/stepDelegationGate.ts) 检查调用是否落在委派范围 | [delegationChain](../tests/unit/delegationChain.test.ts) |
| `delegationSigner` | 安全 A | — | 显式签名器 > 复用本次启动的 agentIdentity > 无 | [subagentRunner](../src/kernel/subagent/subagentRunner.ts) 决定子代委派签发能力 | [delegationWiring](../tests/contract/delegationWiring.test.ts) |
| `delegationPrincipal` | 安全 A | — | 缺省 local | [subagentRunner](../src/kernel/subagent/subagentRunner.ts) 生成下级授权的主体 | [subagentRunner.coverage](../tests/coverage/wave6/core/subagentRunner.coverage.test.ts) |
| `delegationTrust` | 安全 A | — | 未提供时无额外委派信任材料 | [subagentRunner](../src/kernel/subagent/subagentRunner.ts) 校验委派链信任 | [subagentRunner.coverage](../tests/coverage/wave6/core/subagentRunner.coverage.test.ts) |
| `delegationRevocations` | 安全 A | — | 无额外撤销端口 | [subagentRunner](../src/kernel/subagent/subagentRunner.ts) 接入令牌撤销检查 | [subagentRunner.coverage](../tests/coverage/wave6/core/subagentRunner.coverage.test.ts) |
| `delegationUsage` | 安全 C | — | 显式共享计数器优先，否则按令牌创建 | [subagentRunner](../src/kernel/subagent/subagentRunner.ts) 累计父子共享用量 | [subagentRunner.coverage](../tests/coverage/wave6/core/subagentRunner.coverage.test.ts) |

### 记忆与预算

| 字段 | 归属 | 文件组 | 默认与优先级 | 消费点 | 相关测试 |
| --- | --- | --- | --- | --- | --- |
| `longTermMemory` | 上下文 A | — | 注入端口优先，否则创建 FileLongTermMemory，未给路径时不持久化 | [memoryStackAssembler](../src/kernel/config/memoryStackAssembler.ts) 选择记忆后端 | [memoryGovernance](../tests/unit/memoryGovernance.test.ts) |
| `longTermMemoryPath` | 上下文 A | — | 路径回退 .attestkern/longterm/memory.jsonl，只有显式指定才持久化 | [memoryStackAssembler](../src/kernel/config/memoryStackAssembler.ts) 定位记忆文件及同目录的整理游标 | [stackResidual.coverage](../tests/coverage/wave5/receipts-config/stackResidual.coverage.test.ts) |
| `longTermMemoryGovernance` | 上下文 B | `memory` | 装配时除 false 外开启，覆盖存储层的环境回退 | [memoryStackAssembler](../src/kernel/config/memoryStackAssembler.ts) 控制记忆治理 | [workspaceTrust](../tests/unit/workspaceTrust.test.ts) |
| `longTermMemoryScope` | 上下文 B | — | 启动时去除首尾空白，拒绝空作用域 | [contextSettings](../src/kernel/config/slices/contextSettingsSlice.ts) 规范化作用域，[memoryTools](../src/kernel/composition/tools/memoryTools.ts) 约束记忆工具与提取器的作用域 | [subagentIsolationWiring](../tests/unit/subagentIsolationWiring.test.ts) |
| `memoryConsolidate` | 上下文 B | — | 显式 true 且有模型时创建提取器 | [memoryStackAssembler](../src/kernel/config/memoryStackAssembler.ts) 控制自动整理记忆 | [stackResidual.coverage](../tests/coverage/wave5/receipts-config/stackResidual.coverage.test.ts) |
| `memoryConsolidateMaxFacts` | 上下文 B | — | MemoryExtractor 默认 8 | [memoryStackAssembler](../src/kernel/config/memoryStackAssembler.ts) → [memoryExtractor](../src/kernel/adapters/memory/memoryExtractor.ts) 限制每次提取的事实条数 | [memoryGovernance](../tests/unit/memoryGovernance.test.ts)、[configConsumers](../tests/unit/config/configConsumers.test.ts) |
| `memoryIncludeToolOutput` | 上下文 B | — | false | [memoryStackAssembler](../src/kernel/config/memoryStackAssembler.ts) → [memoryExtractor](../src/kernel/adapters/memory/memoryExtractor.ts) 决定提取时是否包含工具输出 | [stackResidual.coverage](../tests/coverage/wave5/receipts-config/stackResidual.coverage.test.ts) |
| `longTermMemoryEncryption` | 上下文 B | `memory` | 文件持久化时除 false 外加密 | [memoryStackAssembler](../src/kernel/config/memoryStackAssembler.ts) 为文件记忆配置加密编码器 | [configValidation](../tests/coverage/config/configValidation.test.ts) |
| `longTermMemoryKeyFile` | 上下文 A | `memory` | 工作区下 .attestkern/longterm/memory.key，受路径守卫限制 | [memoryStackAssembler](../src/kernel/config/memoryStackAssembler.ts) 定位密钥文件 | [stackResidual.coverage](../tests/coverage/wave5/receipts-config/stackResidual.coverage.test.ts) |
| `costBudgetUsd` | 模型 B | `cost` | costBudget 同名字段，无缺省总额，正值启用 | [budgetModelAssembler](../src/kernel/config/budgetModelAssembler.ts) 创建累计费用预算 | [costBudgetSlice](../tests/unit/config/costBudgetSlice.test.ts) |
| `toolCache` | 工具 B | `tools` | 标准工具路径显式启用，CachedToolPort 默认上限 128 | [toolStackAssembler](../src/kernel/config/toolStackAssembler.ts) 决定是否缓存工具结果 | [configSectionValidators](../tests/coverage/config/configSectionValidators.test.ts) |
| `turnCostEnvelopeUsd` | 模型 B | `cost` | costBudget 同名字段，无缺省额度，正值启用 | [agentStepAssembler](../src/kernel/composition/agentStepAssembler.ts) 为本回合设置费用上限 | [turnCostEnvelope](../tests/unit/turnCostEnvelope.test.ts) |
| `routePricing` | 模型 B | — | 显式定价 > 路由条目定价 > pricing.json > DEFAULT_FALLBACK_PRICE | [routePricing](../src/kernel/adapters/model/routePricing.ts) 计算路由对应费用 | [routePricingDefaults](../tests/unit/routePricingDefaults.test.ts) |
| `costBudgetOnExceed` | 模型 B | `cost` | 缺省 fail，可选 warn。硬预算可用 `{ mode: 'fail', pendingLimit: 256 }`，在途与未决合计上限为 1 至 65536 的整数，默认 256 防止无限积压。无环境覆盖 | [budgetModelAssembler](../src/kernel/config/budgetModelAssembler.ts) 决定超支时拒绝或警告 | [costBudgetSlice](../tests/unit/config/costBudgetSlice.test.ts) |
| `costBudgetSoftRatio` | 模型 B | `cost` | costBudget 同名字段，0.8，范围 (0,1] | [budgetModelAssembler](../src/kernel/config/budgetModelAssembler.ts) 计算软预算阈值 | [costBudgetSlice](../tests/unit/config/costBudgetSlice.test.ts) |

### 目标、语言服务、上下文与安全策略

| 字段 | 归属 | 文件组 | 默认与优先级 | 消费点 | 相关测试 |
| --- | --- | --- | --- | --- | --- |
| `goalMaxIterations` | 扩展 B | — | goalRunner 的 DEFAULT_GOAL_MAX_ITERATIONS 为 10 | [agentTools](../src/kernel/composition/tools/agentTools.ts) 限制目标迭代次数 | [configToolRegistryLateBinding](../tests/unit/configToolRegistryLateBinding.test.ts) |
| `lspServer` | 工具 A | — | 不配置则不建服务，命令非空，根 URI 默认取工作区 | [lspInstaller](../src/kernel/config/lspInstaller.ts) 按启动快照的 limits.lsp 延迟创建语言服务 | [providerPresetsBudgetConfig.coverage](../tests/coverage/wave5/receipts-config/providerPresetsBudgetConfig.coverage.test.ts) |
| `live` | 宿主 A | — | 显式端口 > 包含 ConsoleLiveView 的 CompositeLiveView | [stepRunner](../src/kernel/core/stepRunner.ts) 接收流式输出 | [workbenchBridge](../tests/contract/workbenchBridge.test.ts) |
| `evolution` | 扩展 A | — | 可直接注入，启用 RLVR 时由运行时构建 | [runtime](../src/kernel/composition/runtime.ts) 提供演化控制端口 | [runtimeEvolution.coverage](../tests/coverage/wave8/core/runtimeEvolution.coverage.test.ts) |
| `evolutionRlvr` | 扩展 B | `evolution` | 显式 enabled 才装配，autoRun 需另开 | [runtime](../src/kernel/composition/runtime.ts) 配置自动演化 | [runtimeEvolution.coverage](../tests/coverage/wave8/core/runtimeEvolution.coverage.test.ts) |
| `promptInjectionGuard` | 安全 B | — | 缺省 off，由 EnforcementModeResolver 解释开关和模式 | [toolResultPipeline](../src/kernel/security/toolResultPipeline.ts) 按模式处理可疑工具结果 | [promptInjectionThreshold](../tests/unit/promptInjectionThreshold.test.ts) |
| `capflow` | 安全 B | `capflow` | 缺省或 off 不建评估器，相对策略路径限制在工作区内 | [AgentPolicyInstaller](../src/kernel/security/install/agentPolicyInstaller.ts) 构造信息流策略评估器 | [capflowWiring](../tests/unit/capflowWiring.test.ts) |
| `retrievalContext` | 上下文 B | `context` | kernel/retrieval-context.json，缺省 off | [configSnapshotComposer](../src/kernel/composition/configSnapshotComposer.ts) → [retrievalContextSupply](../src/kernel/context/retrievalContextSupply.ts) 控制检索结果注入 | [configSectionValidators](../tests/coverage/config/configSectionValidators.test.ts) |
| `semanticRecall` | 上下文 B | `context` | mode > 环境值 1 > kernel/semantic-recall.json 的 off | [RuntimeConfigInstaller](../src/kernel/config/runtimeConfigInstaller.ts) 传入已校验的配置和启动环境快照，[embeddingStackAssembly](../src/kernel/config/embeddingStackAssembly.ts) 决定是否装配向量召回 | [semanticRecallConfig](../tests/unit/semanticRecallConfig.test.ts) |
| `contextPolicy` | 上下文 B | `context` | kernel/context-policy.json | [stepContextBuilder](../src/kernel/context/stepContextBuilder.ts) 应用上下文裁剪与选择规则 | [contextPolicyConfig](../tests/unit/contextPolicyConfig.test.ts) |
| `promptInjectionGuardWeakPolicy` | 安全 B | — | 缺省 block，可指定 observe | [toolResultPipeline](../src/kernel/security/toolResultPipeline.ts) 应用弱信号处置策略 | [toolResultPipeline.coverage](../tests/coverage/wave6/core/toolResultPipeline.coverage.test.ts) |
| `promptInjectionGuardThresholds` | 安全 B | — | 外部与未知来源 1，文件 2，本地 3 | [toolResultPipeline](../src/kernel/security/toolResultPipeline.ts) 按来源应用判定阈值 | [promptInjectionThreshold](../tests/unit/promptInjectionThreshold.test.ts) |
| `selfVerify` | 安全 B | — | 显式 enabled 才创建策略 | [toolStackAssembler](../src/kernel/config/toolStackAssembler.ts) 决定是否启用自验证 | [configResidual.coverage](../tests/coverage/wave7/protocols/configResidual.coverage.test.ts) |
| `decisionEngine` | 工具 B | `decision` | 缺省关闭，shadow 和 enforce 下 trace 缺省开启 | [patchCandidatesTool](../src/kernel/adapters/tool/fs/patchCandidatesTool.ts) 决定候选补丁的裁决模式与记录 | [decisionEngineInjection](../tests/unit/decisionEngineInjection.test.ts) |
| `decisionEnginePort` | 工具 A | — | 未提供且已开启决策模式时启动拒绝 | [toolStackAssembler](../src/kernel/config/toolStackAssembler.ts) 注入候选裁决端口 | [decisionEngineInjection](../tests/unit/decisionEngineInjection.test.ts) |
| `authZenPolicy` | 安全 A | — | 未配置无附加策略。配置须含 evaluate 和 64 位小写十六进制摘要。可选 organization 只由可信宿主提供，须启用审计与强制裁决，提供受保护的绝对登记目录、加载及撤销检查 | [AgentPolicyInstaller](../src/kernel/security/install/agentPolicyInstaller.ts) 构造 AuthZenFloorPolicy 并按需绑定组织发布 | [authZenFloorPolicy](../tests/unit/authZenFloorPolicy.test.ts)、[organizationPolicy](../tests/contract/organizationPolicy.test.ts)、[绑定检查](../tests/unit/organizationPolicyBinding.test.ts) |

### 技能、媒体与运行配置

| 字段 | 归属 | 文件组 | 默认与优先级 | 消费点 | 相关测试 |
| --- | --- | --- | --- | --- | --- |
| `skills` | 扩展 A | `skills` | 显式注册技能，已注册同名项优先，文件值为配置描述 | [skillStackAssembler](../src/kernel/config/skillStackAssembler.ts) 安装技能 | [stackResidual.coverage](../tests/coverage/wave5/receipts-config/stackResidual.coverage.test.ts) |
| `allowWorkspaceSkills` | 扩展 B | — | 只有 true 才发现工作区技能，另有 agentsSkills 开关 | [skillStackAssembler](../src/kernel/config/skillStackAssembler.ts) 限定本地技能来源 | [skillPreapproval](../tests/unit/skillPreapproval.test.ts) |
| `media` | 工具 B | `media` | 参数优先，帧数 8，最大边 1024，超时 120000 ms 均有环境入口 | [RuntimeConfigInstaller](../src/kernel/config/runtimeConfigInstaller.ts) → [mediaConfigResolver](../src/kernel/config/mediaConfigResolver.ts) 解析媒体处理参数 | [mediaDomain](../tests/unit/mediaDomain.test.ts) |
| `plugin` | 扩展 B | `plugins` | 显式启用，默认拒绝，自定义工具路径跳过安装 | [pluginStackAssembler](../src/kernel/config/pluginStackAssembler.ts) 加载插件并检查权限 | [pluginWiring](../tests/unit/pluginWiring.test.ts) |
| `capability` | 扩展 B | `plugins` | 仅 enabled 为 true 时组装 | [toolStackAssembler](../src/kernel/config/toolStackAssembler.ts) → [capabilityStackAssembler](../src/kernel/config/capabilityStackAssembler.ts) 启用能力栈与元数据工具 | [capabilityMetadataLoopback](../tests/unit/capabilityMetadataLoopback.test.ts) |
| `ssrfPolicy` | 安全 B | `sandbox` | ssrf.json 为基础，另有出口代理约束 | [AgentPolicyInstaller](../src/kernel/security/install/agentPolicyInstaller.ts) 构造网络策略，父子工具共用本实例的代理端点 | [ssrfWiring](../tests/unit/ssrfWiring.test.ts) |
| `limits` | 启动 B | `tools` | 逐项显式值 > 环境 > limits.json，特殊读取点见下表 | [configSnapshotComposer](../src/kernel/composition/configSnapshotComposer.ts) → [runtimeLimits](../src/kernel/util/runtimeLimits.ts) 解析各域的资源限制 | [runtimeLimitsFullResolution](../tests/unit/runtimeLimitsFullResolution.test.ts) |
| `interjection` | 核心 D | `context` | interjection.json，按配置生成词表 | [agent](../src/kernel/core/agent.ts) 识别用户插话 | [configSectionValidators](../tests/coverage/config/configSectionValidators.test.ts) |
| `calibratedAutonomy` | 安全 B | `approval` | kernel/calibratedAutonomy.json | [corePortsAssembler](../src/kernel/config/corePortsAssembler.ts) 装配校准审批 | [calibratedAutonomy](../tests/unit/calibratedAutonomy.test.ts) |
| `rbac` | 安全 B | `approval` | 显式启用并检查角色配置 | [policySnapshotBuilder](../src/kernel/governance/policySnapshotBuilder.ts) 形成角色权限快照 | [configSectionValidators](../tests/coverage/config/configSectionValidators.test.ts) |
| `runtimeTelemetry` | 观测 A | — | 宿主 `telemetry: false` 关闭。显式端口或落盘选项优先，省略时复用配置端口 | [telemetryInstaller](../src/kernel/bootstrap/telemetryInstaller.ts) 选择实例，[runtime](../src/kernel/composition/runtime.ts) 接入 EvolutionSignalCollector | [embedOneCall](../tests/contract/embedOneCall.test.ts)、[evolutionSignalRouting](../tests/unit/evolutionSignalRouting.test.ts) |

## 派生字段

由组合层生成，未提供可选依赖时相应能力可能关闭。宿主无需向文件写入这些成员。

| 字段 | 归属 | 生成条件或来源 | 消费点 | 相关测试 |
| --- | --- | --- | --- | --- |
| `authZenEvaluator` | 安全 A | 由 AgentPolicyInstaller 校验配置并构造 | [runtime](../src/kernel/composition/runtime.ts) 接入外部授权策略 | [authZenFloorPolicy](../tests/unit/authZenFloorPolicy.test.ts) |
| `calibratedApproval` | 安全 A | CorePortsAssembler 按 calibratedAutonomy 装配 | [agentStepAssembler](../src/kernel/composition/agentStepAssembler.ts) 裁决经过校准的审批 | [calibratedAutonomy](../tests/unit/calibratedAutonomy.test.ts) |
| `capflowAssessor` | 安全 A | 每棵代理树只装配一个评估器和一份台账 | [runWorkflowTool](../src/kernel/autonomy/tools/workflow/runWorkflowTool.ts) 评估工作流的信息流 | [委派隔离](../tests/unit/config/configConsumers.test.ts) |
| `capflowInheritedTask` | 安全 C | 子任务从 SubagentRuntimeFactory 继承，执行时截断 | [stepToolCapflow](../src/kernel/core/stepToolCapflow.ts) 约束下级任务的输入 | [inheritedCfiWindow](../tests/unit/inheritedCfiWindow.test.ts) |
| `spiller` | 工具 A | CorePortsAssembler 用 spill 和内联阈值创建 ToolResultSpiller | [toolResultPipeline](../src/kernel/security/toolResultPipeline.ts) 外置过长工具结果 | [toolResultSpillFailSoft](../tests/unit/toolResultSpillFailSoft.test.ts) |
| `attachmentSpiller` | 存储 A | [SessionStorageInstaller](../src/kernel/adapters/storage/install/sessionStorageInstaller.ts) 只为有目录的 JSONL 存储创建，子代使用自己的会话目录 | [toolResultPipeline](../src/kernel/security/toolResultPipeline.ts) 外置会话附件 | [toolResultPipeline](../tests/unit/toolResultPipeline.test.ts) |
| `discovery` | 工具 A | CorePortsAssembler 构造发现端口 | [toolSearchTool](../src/kernel/adapters/tool/meta/toolSearchTool.ts) 检索可用工具 | [toolSearch](../tests/unit/toolSearch.test.ts) |
| `turnDiffTracker` | 工具 A | CorePortsAssembler 依 turnDiff 创建，false 时省略 | [runtime](../src/kernel/composition/runtime.ts) → [turnCompletionJudge](../src/kernel/core/loop/turnCompletionJudge.ts) 根据本轮变更执行完成检查 | [turnDiffReset](../tests/unit/turnDiffReset.test.ts) |
| `hooks` | 工具 A | 随 turnDiff 装配的工具钩子 | [stepToolExecutor](../src/kernel/core/stepToolExecutor.ts) 在执行时运行钩子 | [turnDiffReset](../tests/unit/turnDiffReset.test.ts) |
| `repoMapContext` | 上下文 A | 由共享索引池取得工作区引擎 | [agentStepAssembler](../src/kernel/composition/agentStepAssembler.ts) → [repoMapInjector](../src/kernel/context/repoMapInjector.ts) 生成仓库结构上下文 | [compositionDisposeRepoMap](../tests/unit/compositionDisposeRepoMap.test.ts) |
| `scratchpad` | 上下文 A | 工作区 FileScratchpad | [contextCompactor](../src/kernel/context/compaction/contextCompactor.ts) 压缩时保存草稿信息 | [configToolRegistryLateBinding](../tests/unit/configToolRegistryLateBinding.test.ts) |
| `memoryExtractor` | 上下文 A | MemoryStackAssembler 按 memoryConsolidate 和模型装配 | [agentStepAssembler](../src/kernel/composition/agentStepAssembler.ts) 提取并整理记忆 | [memoryExtractorPrompts](../tests/unit/memoryExtractorPrompts.test.ts) |
| `budgetDegrade` | 模型 C | 运行时降级信号，启用成本预算后宿主可通过 `billing` 查询、核对未决用量 | [repoMapInjector](../src/kernel/context/repoMapInjector.ts) 降级检索，[attestKernel](../src/kernel/bootstrap/attestKernel.ts) 读取扣除预留后的余额 | [降级](../tests/unit/contextPolicyDegrade.test.ts)、[费用核对](../tests/unit/routingBudgetEvidence.test.ts) |
| `lsp` | 工具 A | LspInstaller 从 lspServer 创建 | [RuntimeConfigInstaller](../src/kernel/config/runtimeConfigInstaller.ts) → [writeChecks](../src/kernel/composition/tools/writeChecks.ts) 注册语言服务工具 | [lspWorkspaceBoundary](../tests/unit/lspWorkspaceBoundary.test.ts) |
| `identity` | 安全 A | ConfigBuilder 从 agentIdentity 创建 | [agentStepAssembler](../src/kernel/composition/agentStepAssembler.ts) 作为 CTA 签名器并支持身份工具 | [delegationWiring](../tests/contract/delegationWiring.test.ts) |
| `reviewerModel` | 模型 A | reviewModel 指定路由，缺省使用主模型 | [runtime](../src/kernel/composition/runtime.ts) 为审查工具选择模型 | [providerPresetsBudgetConfig.coverage](../tests/coverage/wave5/receipts-config/providerPresetsBudgetConfig.coverage.test.ts) |
| `embedding` | 上下文 A | EmbeddingStackAssembly 按语义召回配置创建 | [repoMapInjector](../src/kernel/context/repoMapInjector.ts) 为语义召回提供向量 | [semanticRecallConfig](../tests/unit/semanticRecallConfig.test.ts) |
| `skillRegistry` | 扩展 A | SkillStackAssembler 注册显式和可发现技能 | [capabilityStackAssembler](../src/kernel/config/capabilityStackAssembler.ts) 查找可用技能 | [capabilityRegistry](../tests/unit/capabilityRegistry.test.ts) |
| `capabilityStack` | 扩展 A | 按 capability.enabled 装配 | [RuntimeConfigInstaller](../src/kernel/config/runtimeConfigInstaller.ts) 写入解析结果，[attestKernel](../src/kernel/bootstrap/attestKernel.ts) 通过 capabilities() 报告启用状态 | [pluginWiring](../tests/unit/pluginWiring.test.ts) |
| `mediaStack` | 工具 A | MediaStackAssembler 按 media 配置装配 | [kernelCapabilityReader](../src/kernel/bootstrap/kernelCapabilityReader.ts) 向宿主暴露媒体能力 | [pluginWiring](../tests/unit/pluginWiring.test.ts) |
| `pluginStack` | 扩展 A | 标准注册表分支按 plugin 配置安装 | [attestKernelAssembler](../src/kernel/bootstrap/attestKernelAssembler.ts) 启动失败或关闭时释放插件 | [pluginWiring](../tests/unit/pluginWiring.test.ts) |

## 文件配置

[FileConfig](../src/contracts/ports/config/fileConfig.ts) 声明的 55 项中，40 项已在用户表标出分组。下面列出另外 15 项。文件里的 `model` 是字符串，`sandbox`、`elevatedSandbox`、`escalation` 是实现选择，SDK 接收端口。同名不保证类型相同，也不能仅凭通过校验推断宿主已装配。

[ConfigFile.loadLayered](../src/kernel/config/configFile.ts) 从低到高合并用户文件、项目文件、选定的 profile、bundle 补丁和环境映射。工作区信任规则先过滤受约束的层。嵌套对象递归合并，数组和标量由后层替换。直接读取单文件不执行整条合并链。

[ConfigFileCodec](../src/kernel/config/configFileCodec.ts) 按组保存。读入时，组名对应的对象先按配置段解释，旧扁平键与分组同名时要注意对象形态。例如 `media.media` 的外层是组，内层才是字段。文件转换、配置校验和 SDK 注入分别核对，参见[编解码](../tests/unit/configFileCodec.test.ts)、[嵌套文件](../tests/unit/configFileNested.test.ts)与[分层测试](../tests/unit/configLayering.test.ts)。

| 字段 | 归属 | 文件组 | 默认与优先级 | 消费点 | 相关测试 |
| --- | --- | --- | --- | --- | --- |
| `modelAdapter` | 模型 B | `model` | 未指定适配器 | [configFieldSpecs](../src/kernel/config/configFieldSpecs.ts) 校验适配器 ID，具体创建由宿主接入 | [profileLoader](../tests/coverage/config/profileLoader.test.ts) |
| `baseUrl` | 模型 A | `model` | 无文件层缺省地址 | [configFieldSpecs](../src/kernel/config/configFieldSpecs.ts) 接收服务地址，模型路由有独立地址 | [configLayering](../tests/unit/configLayering.test.ts) |
| `apiKey` | 模型 A | `model` | 无密钥，文件内明文存在时优先 | [dpapiConfig](../src/kernel/config/dpapiConfig.ts) 处理密钥存取，环境层可再覆盖 | [dpapiConfig.coverage](../tests/coverage/wave6/core/dpapiConfig.coverage.test.ts) |
| `apiKeyDpapi` | 模型 A | `model` | 无密文，仅在相应明文缺失时解封 | [dpapiConfig](../src/kernel/config/dpapiConfig.ts) 还原 apiKey | [dpapiConfig.coverage](../tests/coverage/wave6/core/dpapiConfig.coverage.test.ts) |
| `storageAdapter` | 存储 B | `storage` | 未指定，选项 memory、jsonl、sqlite | [configFieldSpecs](../src/kernel/config/configFieldSpecs.ts) 校验存储类型，SDK 需要端口 | [configLayering](../tests/unit/configLayering.test.ts)、[configConsumers](../tests/unit/config/configConsumers.test.ts) |
| `storageDir` | 存储 A | `storage` | 未指定目录 | [configFieldSpecs](../src/kernel/config/configFieldSpecs.ts) 接收存储路径，不代替 storage 端口 | [workspaceTrust](../tests/coverage/config/workspaceTrust.test.ts) |
| `approval` | 安全 B | `approval` | 未指定审批模式，区别于 approvals 端口 | [configFieldSpecs](../src/kernel/config/configFieldSpecs.ts) 校验审批策略名 | [configValidation](../tests/coverage/config/configValidation.test.ts) |
| `extends` | 启动 A | `profile` | 无继承，先读父配置 | [profileLoader](../src/kernel/config/profileLoader.ts) 加载配置继承链 | [profileLoader](../tests/coverage/config/profileLoader.test.ts) |
| `locale` | 宿主 B | `ui` | 未指定，zh 或 en | [configFieldSpecs](../src/kernel/config/configFieldSpecs.ts) 文件校验，未见内核消费 | [configFileCodec](../tests/unit/configFileCodec.test.ts) |
| `chatMode` | 宿主 B | `ui` | 未指定，queue 或 steer | [configFieldSpecs](../src/kernel/config/configFieldSpecs.ts) 文件校验，未见内核消费 | [configFileCodec](../tests/unit/configFileCodec.test.ts) |
| `workspace` | 启动 A | `workspace` | 未指定路径，区别于 workspaceRoot | [configFieldSpecs](../src/kernel/config/configFieldSpecs.ts) 接受工作区选择，调用方决定转换 | [configLayering](../tests/unit/configLayering.test.ts) |
| `workspaces` | 启动 A | `workspace` | 未指定列表 | [configValidation](../src/kernel/config/configError/configValidation.ts) 接受多个工作区路径 | [configValidation](../tests/coverage/config/configValidation.test.ts) |
| `pluginProfile` | 扩展 B | `plugins` | 未指定插件配置名 | [configFieldSpecs](../src/kernel/config/configFieldSpecs.ts) 文件校验，未见内核消费 | [workspaceTrust](../tests/coverage/config/workspaceTrust.test.ts) |
| `providerKeys` | 模型 A | `model` | 无厂商凭据表，文件内明文优先 | [dpapiConfig](../src/kernel/config/dpapiConfig.ts) 按厂商封装密钥 | [dpapiConfig.coverage](../tests/coverage/wave6/core/dpapiConfig.coverage.test.ts) |
| `providerKeysDpapi` | 模型 A | `model` | 无密文表，仅相应明文表缺失时解封 | [dpapiConfig](../src/kernel/config/dpapiConfig.ts) 还原 providerKeys | [dpapiConfig.coverage](../tests/coverage/wave6/core/dpapiConfig.coverage.test.ts) |

### 模型重试文件读写

1.1 盘点时，`modelRetry`、`modelRetryMaxAttempts`、`modelRetryBaseDelayMs` 能通过配置校验，但读取文件时报未知键，保存时丢失。1.2 已将三项加入 `model` 分组，继续接受旧扁平键。重试与熔断现在共用同一文件分组。

[读写往返测试](../tests/unit/configFileNested.test.ts)以关闭重试、最多 4 次、基础延迟 200 ms 为例，核对扁平读取、分组保存和读回。非布尔值、尝试次数为 0、延迟超过上限仍拒绝。[字段归属测试](../tests/unit/config/configSliceFieldGuard.test.ts)逐项核对切片的文件键恰好属于一个分组。

## 切片对应关系

| 归属 | 已有映射和缺省来源 | 生产使用与检查 |
| --- | --- | --- |
| [modelAccess](../src/kernel/config/slices/modelAccessSlice.ts) | 用户表中 6 个模型重试与熔断键经 [ModelAccessProjection](../src/kernel/config/slices/modelAccessProjection.ts) 改为表内短名。另有 `maxDelayMs = 15000`、`jitter = 0.1`，来自 DEFAULT_RETRY_POLICY，无对应旧文件键 | ConfigBuilder 选择包装器，重试策略和熔断器执行。[切片测试](../tests/unit/config/modelAccessSlice.test.ts) |
| [modelRouting](../src/kernel/config/slices/modelRoutingSlice.ts) | 同名接收 `reasoning`、`modelRouter`、`routePricing`，只投影显式值。前两项可从文件读取 | Agent 读取推理档位，ConfigBuilder 选择路由，BudgetModelAssembler 优先采用宿主价目表。[快照与计费测试](../tests/unit/config/modelRoutingSlice.test.ts) |
| [costBudget](../src/kernel/config/slices/costBudgetSlice.ts) | `costBudgetUsd`、`turnCostEnvelopeUsd`、`costBudgetSoftRatio`、`costBudgetOnExceed` 维持同名，由 [CostBudgetProjection](../src/kernel/config/slices/costBudgetProjection.ts) 提供 | BudgetModelAssembler 与 AgentStepAssembler 分别使用总预算和回合额度。[切片测试](../tests/unit/config/costBudgetSlice.test.ts) |
| [repoMapCache](../src/kernel/config/slices/repoMapCacheSlice.ts) | 环境映射 `repoMapTtlMs` 与 `embedBatch`，默认分别取索引缓存的 DEFAULT_TTL_MS 和按模型维度推算的批量 | RepoMapInjectorFactory 传给当前实例的索引请求。[批量行为测试](../tests/coverage/wave5/core-util/contextExtras.coverage.test.ts)与[缓存测试](../tests/unit/config/repoMapCacheSlice.test.ts) |
| [runtimePolicy](../src/kernel/config/slices/runtimePolicySlice.ts) | 启动时按下表解析循环开关、软硬时限、技能字符数、输出上限、回合软硬预算与上下文窗口，沿用各键的零值与非法值语义 | [RuntimePolicyResolver](../src/kernel/config/runtimePolicyResolver.ts) 创建只读策略供主循环读取。[隔离测试](../tests/unit/config/runtimeFlagsInjection.test.ts) |
| [limits](../src/kernel/config/schema/runtimeLimitsSlice.ts) | 7 组 29 项。键和范围来自 [LIMIT_SCHEMA](../src/kernel/config/schema/runtimeLimitsSchema.ts)，基值来自 [limits.json](../defaults/limits.json) | ConfigFactory 将同一份解析结果交给 LSP、媒体和工具。独立 HTTP 服务仅读本组。[限额测试](../tests/unit/runtimeLimitsFullResolution.test.ts) |
| [contextSettings](../src/kernel/config/slices/contextSettingsSlice.ts) | 两个压缩上限接受非负安全整数。确定性压缩、原生计数、记忆治理、加密与工具输出开关均保留未指定状态。作用域仅由 SDK 传入，去除首尾空白后必须非空。上下文策略、检索和语义召回共用文件与 SDK 校验规则 | AgentCompactor 和 MemoryStackAssembler 使用启动快照。原生计数和语义召回显式关闭时优先于环境开关。检索条数与令牌上限须为正安全整数，缓存命中率阈值严格介于 0 和 1 之间 |
| [approvalPolicy](../src/kernel/config/slices/approvalPolicySlice.ts) | 计划模式、审批缓存、缓存容量、审批暂停。未开启缓存也拒绝非正容量 | ConfigBuilder 选择缓存策略，ToolGate 读取计划模式。显式关闭暂停优先于环境开关 |
| [accessPolicy](../src/kernel/config/slices/accessPolicySlice.ts) | `permission`、`rbac`、`calibratedAutonomy`、`capflow` 和 `ssrfPolicy` 共用文件与 SDK 段规则。未传时不创建策略对象 | 审批、角色、校准、信息流及网络策略沿用各自的消费者。仅 SDK 可传出站回调和已解析策略。[文件与启动快照测试](../tests/unit/config/securityPolicySlices.test.ts) |
| [toolSafety](../src/kernel/config/slices/toolSafetySlice.ts) | SDK 的 `ctaMode`、`promptInjectionGuard`、`promptInjectionGuardWeakPolicy`、`promptInjectionGuardThresholds` 和 `selfVerify`，另有宿主启动参数 `minimumIsolation`。无新增环境或文件键 | 宿主 CTA 默认为 shadow。自验显式启用后可由 [selfVerify.reporter](../tests/contract/verificationReporter.test.ts) 注入独立计数。[隔离策略](../tests/contract/isolationGuard.test.ts) 由组合根绑定普通和提权沙箱，来源未知时四轴都必需。[SDK 测试](../tests/contract/sdkConfigValidation.test.ts) |
| [auditPolicy](../src/kernel/config/slices/auditPolicySlice.ts) | 宿主默认开启审计记录和效果日志，直接构建保留缺省。显式 false 在两条路径上都有效 | ToolCallAuditTrail 和 Agent 消费解析值。[启动检查](../tests/unit/config/configSnapshotComposer.test.ts)覆盖这三个切片的缺省、覆盖、冻结、非法值及未知键 |
| [turnLimits](../src/kernel/config/slices/turnLimitsSlice.ts) | 主任务步数 `maxSteps` 默认 0，支持文件键和 `ATTESTKERN_MAX_STEPS`。本切片的 `turnTokenBudget` 只收 SDK 输入。两者均要求非负安全整数 | [步数优先级](../tests/unit/config/envSnapshotInjection.test.ts)与[预算边界](../tests/unit/config/configSnapshotComposer.test.ts)。AgentLimits 优先采用 SDK 正数预算，未提供或为 0 时使用 runtimePolicy 的环境预算 |
| [workspaceSkills](../src/kernel/config/slices/workspaceSkillsSlice.ts) | `allowWorkspaceSkills` 仅接受 SDK 布尔值，未指定时不加载工作区技能 | SkillStackAssembler 只在显式开启后发现工作区技能。[技能预审批测试](../tests/unit/skillPreapproval.test.ts) |
| [extensionSettings](../src/kernel/config/slices/extensionSettingsSlice.ts) | 插件、演化奖励和能力策略共用 SDK 与文件校验规则。权限、信任与隔离档位限定在既有枚举内。候选数、采样数和归档上限为正安全整数，奖励与增益阈值允许 0 | PluginStackAssembler、Runtime 和 CapabilityStackAssembler 读取启动快照。[扩展配置测试](../tests/unit/config/extensionSettingsSlice.test.ts)核对文件分组、显式关闭、非法值与快照隔离 |
| [agentLimits](../src/kernel/config/slices/agentLimitsSlice.ts) | SDK 的子代理深度、并发、步数和目标迭代上限共用所属模块的默认值。并发和迭代为正整数，深度和步数允许零 | ConfigBuilder 生成子代理配置，AgentTools 传给执行器 |
| [memoryConsolidation](../src/kernel/config/slices/memoryConsolidationSlice.ts) | 仅 SDK 可开启，默认关闭。每回合最多 8 条事实，显式 0 保留 | MemoryStackAssembler 只在启用且有模型时创建 MemoryExtractor |
| [spillStorage](../src/kernel/config/slices/spillStorageSlice.ts) | SDK 可选 file 或 memory。文件数默认 512，0 关闭计数限制 | ConfigBuilder 优先复用注入端口。FileSpill 仍受字节上限约束 |
| [toolSettings](../src/kernel/config/slices/toolSettingsSlice.ts) | 延迟工具名清单只接受 SDK 输入。读缓存、决策和媒体段同时接受文件与 SDK 输入。缓存上限为正安全整数，最终决策配置须指定模式。媒体有限数沿用原有取整和范围限制 | ToolStackAssembler 处理延迟加载、读缓存和决策端口。MediaStackAssembler 按启动环境解析媒体参数。[工具设置测试](../tests/unit/config/toolSettingsSlice.test.ts)覆盖缺省、分层、拒绝与快照隔离 |
| [toolExecution](../src/kernel/config/slices/toolExecutionSlice.ts) | 仅 SDK 可设。`native` 只有显式 true 时才启用原生工具后端。turnDiff 默认开启，关闭时跳过跟踪器与钩子。工具超时和执行器共用默认值。外溢内联和预览字节数为非负安全整数，预览上限与上下文裁剪阈值一致 | ToolExecutionGuard 控制超时。CorePortsAssembler 使用解析结果，只有两项外溢参数均未指定时才采用 read_file 专用策略。[边界测试](../tests/unit/config/configSnapshotComposer.test.ts) |

扩展接口的 [RepoMapContextOptions](../src/contracts/ports/context/repoMapContextOptions.ts) 新增可选的 `embedBatch`。未传时按维度推算，原有调用方无需修改。顶层 SDK 保持原有符号。

## 一次启动的只读快照

[SDK 装配入口](../src/kernel/bootstrap/attestKernelAssembler.ts)在异步启动前固定环境。直接调用 [ConfigFactory.build](../src/kernel/config/configFactory.ts) 时，从构建配置开始固定。两条路径都由 [ConfigSnapshotComposer](../src/kernel/composition/configSnapshotComposer.ts) 按模块清单组合上表的切片，之后由 [RuntimeConfigInstaller](../src/kernel/config/runtimeConfigInstaller.ts) 安装端口。宿主先校验切片，再初始化回执，延迟就绪的事件、用户响应和遥测端口不触发第二次解析。模型、审查模型和子代理的模型包装器使用同一份重试与熔断策略，分别保留运行状态。预算装配直接使用解析结果。

- SDK 的 `maxSteps` 依次取顶层参数、`config.maxSteps`、环境值和默认值。宿主可以把 `configFile.load` 返回的同名文件值传给 `config`。显式 0 不限步数。环境全空白按未设置处理，实际采用的非法数值拒绝启动。审批挂起、原生记账的显式 false 优先于环境开关。
- 旧入口 `configFile.loadLayered` 保留已有的环境覆盖 profile 和文件的顺序。其返回值已经合并，SDK 不再能从中区分各层。文件中的模型名、存储名等由宿主转换为相应端口，SDK 不自动读取工作区文件。
- 旧字段投影只读。声明式配置按值复制，模型、存储、回调等端口保留身份。代理端点在实例内部单独分配，以便启动后填入端口和令牌。完整环境不写入可枚举配置，也不随子代理启动策略序列化。
- 分步启动时将构建返回的配置实例交给 `Runtime.createRuntime`。自行组装或展开复制所得的配置没有原实例的内部绑定，视为一次新启动。主实例与子代理共享启动策略、索引缓存参数和工具资源锁。子代理独立确定步数、沙箱和会话，沿用父级审计开关，创建自己的审计与授权台账端口。正常回合的 `ask_user` 从工具上下文接收已解析的布尔值。独立调用该工具且未传该字段时，保留[原有环境回退](../tests/integration/resumeKernel.test.ts)。

[启动与真实委派测试](../tests/unit/config/envSnapshotInjection.test.ts)覆盖参数顺序、并发实例、启动后环境变化和主子回合。[只读投影测试](../tests/unit/config/configSnapshotComposer.test.ts)核对嵌套值和端口身份。[子代理隔离测试](../tests/unit/subagentIsolationWiring.test.ts)核对策略引用、超时和独立步数。[代理测试](../tests/unit/compositionDisposeRepoMap.test.ts)核对端口过滤、外部代理和自管代理。

## 配置校验与装配分工

| 入口 | 负责的工作 | 验收 |
| --- | --- | --- |
| [ConfigValidation](../src/kernel/config/configError/configValidation.ts) 与 [ConfigFieldGuard](../src/kernel/config/configError/configFieldGuard.ts) | 文件归一化后检查出口和基础字段，再按既定顺序检查跨字段约束及各配置段。每次完整校验只投影一次模型访问、成本预算和主任务步数。旧数字字段表已移除，枚举和布尔表不重复登记已迁字段。合并多层配置后仍校验最终值 | [字段归属、读取次数与非法输入](../tests/unit/config/configSliceFieldGuard.test.ts) |
| [ConfigSliceFieldGuard](../src/kernel/config/configError/configSliceFieldGuard.ts) | 文件与启动装配共用模型和预算字段映射及切片规则。文件中的非正预算会被拒绝，SDK 传入非正预算保留关闭预算的旧语义。文件校验不写回切片默认值。限额段仍由 [LimitsConfigValidator](../src/kernel/config/limitsConfigValidator.ts) 转交限额切片，保留路径提示 | [预算投影](../tests/unit/config/costBudgetSlice.test.ts)与[限额解析](../tests/unit/runtimeLimitsFullResolution.test.ts) |
| [ConfigBuilder](../src/kernel/config/configBuilder.ts) 与 [RuntimeConfigInstaller](../src/kernel/config/runtimeConfigInstaller.ts) | 父子共享的工作区、步数、目标迭代上限、审计、委派与回合预算只装配一次。显式委派签发器优先，缺省复用本次创建的身份。子代沿用父级计划和角色约束，独立持有模型包装器，按子任务上限执行 | [装配与身份隔离](../tests/unit/config/envSnapshotInjection.test.ts)及[角色与步数](../tests/coverage/final2/config/attestkern-200d-config.test.ts) |
| [ConfigSnapshotComposer.inherited](../src/kernel/composition/configSnapshotComposer.ts) | 父级配置与子代重建共用 13 个字段的白名单，覆盖记忆作用域、委派、审计、CTA、效果日志和回合预算。保留显式 false 和 0。代理的工作区、工具、存储和模型另行装配 | [子代配置与隔离](../tests/unit/subagentIsolationWiring.test.ts) |
| [AgentPolicyInstaller](../src/kernel/security/install/agentPolicyInstaller.ts) | 按工作区解析策略文件，装配 CapFlow、AuthZEN、提示注入防护与出站访问策略。台账由执行端口持有，配置声明保持只读 | [策略路径](../tests/unit/configPathAndLoad.test.ts)、[同树共享与跨树隔离](../tests/unit/config/configConsumers.test.ts) |
| [ConfigSections](../src/contracts/ports/config/configSections.ts) | 主实例和子代理各自在配置定稿时生成一次冻结视图。读取分区复用本实例的视图。展开复制配置后重新投影，手工构造的可变配置仍按调用投影 | [分区白名单与只读契约](../tests/unit/configSections.test.ts) |

SDK 缺省开启审计和效果日志，CTA 采用 `shadow`。直接使用 `ConfigFactory.build` 保留未指定的值。运行实例默认开启记忆治理，只有显式 `longTermMemoryGovernance: false` 关闭。独立构造 [FileLongTermMemory](../src/kernel/adapters/memory/fileLongTermMemory.ts) 且没有传治理选项时，仍可通过环境值 `0` 关闭。两条路径分别由[运行配置测试](../tests/unit/config/envSnapshotInjection.test.ts)和[存储测试](../tests/coverage/wave2/assembly-memory/fileLongTermMemory.coverage.test.ts)验证。

## 环境键与运行时开关

旧方案按 98 项估算。当前 [ENV](../src/contracts/ports/config/envName.ts) 有 99 个名称，下列三表分别登记其中的 13、18、68 个。再加上限额文件的 20 个和代码额外定义的 14 个，共 133 个不同的固定名称。只统计项目 `ATTESTKERN_` 命名空间，不含系统变量、第三方服务变量、动态凭据后缀、注释占位符及压缩和检索的格式标记。

例如 [ContextEnv](../src/kernel/context/contextEnv.ts) 注释列举的 12 个旧评测键，以及仅在注释出现的 `ATTESTKERN_AUDIT_HMAC_KEY` 和 `ATTESTKERN_PROJECT_INSTRUCTIONS`，均未计作生产读取。

### 文件环境映射

这 13 个键由 [ENV_MAP](../src/kernel/config/configError/configErrorValues.ts) 映射，[readEnvConfig](../src/kernel/config/configError/configValidation.ts) 去除两端空白并忽略空值，数值项按有限十进制解析后再校验。全部适用上文的文件分层规则，无环境值则沿用下层。实测用户文件中 `agent.maxSteps = 3`、环境设置为 7，分层结果是 7。测试入口为[配置分层](../tests/unit/configLayering.test.ts)。

| 登记键 | 文件字段 | 归属 | 文件或功能入口 |
| --- | --- | --- | --- |
| `ATTESTKERN_MODEL_ADAPTER` | `modelAdapter` | 模型 B | [configValidation](../src/kernel/config/configError/configValidation.ts) 校验适配器 ID，具体创建由宿主接入 |
| `ATTESTKERN_BASE_URL` | `baseUrl` | 模型 A | [configValidation](../src/kernel/config/configError/configValidation.ts) 接收服务地址，模型路由有独立地址 |
| `ATTESTKERN_API_KEY` | `apiKey` | 模型 A | [dpapiConfig](../src/kernel/config/dpapiConfig.ts) 处理密钥存取，环境层可再覆盖 |
| `ATTESTKERN_MODEL` | `model` | 模型 A | [configBuilder](../src/kernel/config/configBuilder.ts) 选择内层模型，再装重试、熔断和预算 |
| `ATTESTKERN_STORAGE_ADAPTER` | `storageAdapter` | 存储 B | [configValidation](../src/kernel/config/configError/configValidation.ts) 校验存储类型，SDK 需要端口 |
| `ATTESTKERN_STORAGE_DIR` | `storageDir` | 存储 A | [configValidation](../src/kernel/config/configError/configValidation.ts) 接收存储路径，不代替 storage 端口 |
| `ATTESTKERN_APPROVAL` | `approval` | 安全 B | [configValidation](../src/kernel/config/configError/configValidation.ts) 校验审批策略名 |
| `ATTESTKERN_REASONING` | `reasoning` | 模型 B | [agent](../src/kernel/core/agent.ts) 形成回合推理配置 |
| `ATTESTKERN_SANDBOX` | `sandbox` | 安全 A | [corePortsAssembler](../src/kernel/config/corePortsAssembler.ts) 选择平台后端并校验组合 |
| `ATTESTKERN_ESCALATION` | `escalation` | 安全 A | [executionTools](../src/kernel/composition/tools/executionTools.ts) 配置提权请求的裁决端口 |
| `ATTESTKERN_ELEVATED_SANDBOX` | `elevatedSandbox` | 安全 A | [corePortsAssembler](../src/kernel/config/corePortsAssembler.ts) 阻止无提权沙箱时放行 |
| `ATTESTKERN_WORKSPACE` | `workspace` | 启动 A | [configValidation](../src/kernel/config/configError/configValidation.ts) 接受工作区选择，调用方决定转换 |
| `ATTESTKERN_MAX_STEPS` | `maxSteps` | 核心 B | [turnPolicy](../src/kernel/core/turn/turnPolicy.ts) 设定本轮步数上限 |

### 运行时开关

[RuntimeFlagsPort](../src/contracts/ports/runtime/runtimeFlagsPort.ts) 有 16 个属性和一个按名取整数的方法。后者有两个规划参数，因此下表有 18 行。优先使用注入的实例，缺省路径见 [RuntimeFlags.resolve](../src/kernel/core/runtimeFlags.ts)。参见[实例隔离](../tests/unit/config/runtimeFlagsInjection.test.ts)与[整数读取](../tests/unit/runtimeFlagsIntEnv.test.ts)。

| 登记键 | 运行时成员 | 归属 | 默认与优先级 | 消费点 |
| --- | --- | --- | --- | --- |
| `ATTESTKERN_MEMORY_TRUSTED_ONLY` | `trustedMemoryOnly` | 上下文 B | 1 开启，缺省关闭 | [agent](../src/kernel/core/agent.ts) 仅采用可信记忆 |
| `ATTESTKERN_MEMORY_PRIMER` | `memoryPrimerEnabled` | 上下文 B | 1 开启，缺省关闭 | [sessionInjector](../src/kernel/context/sessionInjector.ts) 决定是否加入记忆提示 |
| `ATTESTKERN_SKILL_BUDGET_CHARS` | `skillBudgetChars` | 扩展 B | 注入预算优先，环境整数回退 12000 | [sessionInjector](../src/kernel/context/sessionInjector.ts) 限制技能注入字符数 |
| `ATTESTKERN_REPO_MAP` | `repoMapEnabled` | 上下文 B | 0 关闭，缺省开启 | [agentStepAssembler](../src/kernel/composition/agentStepAssembler.ts) 决定是否注入仓库地图 |
| `ATTESTKERN_REVIEW_BLOCK` | `reviewBlock` | 核心 B | 1 开启，缺省关闭 | [turnCompletionJudge](../src/kernel/core/loop/turnCompletionJudge.ts) 控制审查对完成的阻断 |
| `ATTESTKERN_CONTEXT_SHAPERS` | `contextShapersEnabled` | 上下文 B | 0 关闭，缺省开启 | [stepContextBuilder](../src/kernel/context/stepContextBuilder.ts) 决定是否整形上下文 |
| `ATTESTKERN_PLANNING_GUARD` | `planningGuardEnabled` | 核心 B | 0 关闭，缺省开启 | [planningDirective](../src/kernel/core/planning/taskComplexityClassifier/planningDirective.ts) 控制计划提示 |
| `ATTESTKERN_LOOPGUARD` | `loopGuardEnabled` | 核心 B | 0 关闭，缺省开启 | [loopGuard](../src/kernel/core/loop/loopGuard.ts) 控制循环保护 |
| `ATTESTKERN_LOOP_MAX_MS` | `loopMaxMs` | 核心 B | 28800000，0 关闭，非法值警告回退 | [loopGuard](../src/kernel/core/loop/loopGuard.ts) 硬时限 |
| `ATTESTKERN_LOOP_SOFT_MS` | `loopSoftMs` | 核心 B | 1800000，0 关闭，非法值警告回退 | [loopGuard](../src/kernel/core/loop/loopGuard.ts) 软时限 |
| `ATTESTKERN_MAX_OUTPUT_TOKENS` | `maxOutputTokens` | 模型 B | 可选正整数，缺省未指定 | [agentLimits](../src/kernel/core/agentLimits.ts) 限制模型输出 |
| `ATTESTKERN_TURN_TOKEN_BUDGET` | `turnTokenBudget` | 核心 B | 正的 SDK 值 > 环境正整数 > 0 | [agentLimits](../src/kernel/core/agentLimits.ts) 回合硬预算 |
| `ATTESTKERN_TURN_SOFT_TOKEN_BUDGET` | `softTokenBudget` | 核心 B | 有硬限时取其 80% 向下取整且至少 1，否则环境非负数向下取整，回退 5000000 | [agentLimits](../src/kernel/core/agentLimits.ts) 回合软预算 |
| `ATTESTKERN_CONTEXT_WINDOW` | `contextWindow` | 上下文 B | 可选正整数，缺省未指定 | [agentCompactor](../src/kernel/composition/agentCompactor.ts) 约束压缩阈值 |
| `ATTESTKERN_PROVENANCE_GUARD` | `provenanceGuard` | 安全 B | 空、0、false 关闭，1、true 强制，其他按模式解析，未知拒绝 | [stepToolExecutor](../src/kernel/core/stepToolExecutor.ts) 来源保护 |
| `ATTESTKERN_TOOL_EXPOSURE` | `toolExposureMode` | 工具 B | 去空白转小写，off、monotonic 以外取 plan | [stepContextBuilder](../src/kernel/context/stepContextBuilder.ts) 控制工具暴露 |
| `ATTESTKERN_PLANNING_MIN_CHARS` | `int` | 核心 B | 调用方回退 240 | [taskComplexityClassifier](../src/kernel/core/planning/taskComplexityClassifier.ts) 判定复杂任务的最少字符数 |
| `ATTESTKERN_PLANNING_MIN_ACTIONS` | `int` | 核心 B | 调用方回退 1 | [taskComplexityClassifier](../src/kernel/core/planning/taskComplexityClassifier.ts) 判定复杂任务的最少动作数 |

### 其余登记键

下表包含由适配器直接读取的键和父进程写入工作进程的内部字段。后者不作为用户开关。

| 登记键 | 归属 | 读取、声明或写入点 | 默认与用途 |
| --- | --- | --- | --- |
| `ATTESTKERN_AGENTS_SKILLS` | 扩展 B | [RuntimeConfigInstaller](../src/kernel/config/runtimeConfigInstaller.ts) | 1 开启额外技能发现，仍受 allowWorkspaceSkills 限制 |
| `ATTESTKERN_ALLOW_LOCAL_NATIVE` | 工具 B | [attestCliLocator](../src/kernel/security/attestCliLocator.ts) | 已安装或显式为 1 才允许本地原生程序 |
| `ATTESTKERN_ALLOW_REMOTE_PLUGINS` | 扩展 B | [pluginLoader](../src/kernel/plugin/pluginLoader.ts) | 1 允许远程插件，缺省不允许 |
| `ATTESTKERN_APPROVAL_SUSPEND` | 安全 B | [ConfigSnapshotComposer](../src/kernel/composition/configSnapshotComposer.ts) | `AskUserTool` 优先用调用方的审批值，再看显式上下文，缺省用构造时的值 |
| `ATTESTKERN_BROWSER_ENGINE` | 工具 B | [browserScreenshotTool](../src/kernel/adapters/tool/browser/browserScreenshotTool.ts) | cdp 使用 CDP，playwright 或空值使用默认路径，其他值在启动时拒绝 |
| `ATTESTKERN_CACHE_HIT_WARN` | 观测 B | [cacheHitRateWatch](../src/kernel/observability/cacheHitRateWatch.ts) | 缓存命中率告警阈值，缺省 50 |
| `ATTESTKERN_CDP_ENDPOINT` | 工具 A | [browserAvailability](../src/kernel/adapters/browser/browserAvailability.ts) | 可指定 CDP 端点，缺省走浏览器可用性探测 |
| `ATTESTKERN_CHROME_PATH` | 工具 A | [chromeLocator](../src/kernel/adapters/browser/chromeLocator.ts) | 优先于 CHROME_PATH，再自动定位 |
| `ATTESTKERN_CLI_BIN` | 工具 A | [attestCliLocator](../src/kernel/security/attestCliLocator.ts) | 显式指定原生程序位置，缺省按安装位置查找 |
| `ATTESTKERN_CONTAINER_BIN` | 安全 A | [containerSandbox](../src/kernel/adapters/sandbox/containerSandbox.ts) | 指定容器程序，缺省探测可用后端 |
| `ATTESTKERN_CONTAINER_IMAGE` | 安全 A | [containerSandbox](../src/kernel/adapters/sandbox/containerSandbox.ts) | 非空值覆盖 node:22-alpine |
| `ATTESTKERN_EGRESS_ALLOW_HOSTS` | 安全 B | [egressPolicy](../src/kernel/security/egressPolicy.ts) | 出口主机列表，未设置时无额外主机 |
| `ATTESTKERN_EGRESS_ALLOW_PORTS` | 安全 B | [egressPolicy](../src/kernel/security/egressPolicy.ts) | 未指定走策略默认。混合列表只保留 1 至 65535 的整数，非空列表无可用端口时拒绝启动 |
| `ATTESTKERN_EGRESS_ALLOW_PRIVATE` | 安全 B | [egressPolicy](../src/kernel/security/egressPolicy.ts) | 1 允许访问私网，默认不允许 |
| `ATTESTKERN_EGRESS_PROXY` | 安全 B | [runtime](../src/kernel/composition/runtime.ts) | 1 请求启用出口代理，另受沙箱模式约束 |
| `ATTESTKERN_EMBED_BATCH` | 上下文 B | [repoMapInjectorFactory](../src/kernel/composition/repoMapInjectorFactory.ts) | 至少 1 时向下取整，超出安全整数范围或无效则由 SemanticIndex 按维度推算 |
| `ATTESTKERN_EMBED_PRELOAD` | 上下文 B | [transformersEmbeddingAdapter](../src/kernel/adapters/embedding/transformersEmbeddingAdapter.ts) | 1 启用嵌入模型预加载 |
| `ATTESTKERN_EMBEDDING_CACHE_DIR` | 上下文 A | [embeddingStackAssembly](../src/kernel/config/embeddingStackAssembly.ts) | 指定模型缓存目录，缺省由 defaultModelCacheDir 定位 |
| `ATTESTKERN_EMBEDDING_OFFLINE` | 上下文 B | [embeddingStackAssembly](../src/kernel/config/embeddingStackAssembly.ts) | 1 只用本地模型文件 |
| `ATTESTKERN_FFMPEG_PATH` | 工具 A | [ffmpegLocator](../src/kernel/adapters/media/ffmpegLocator.ts) | 指定 ffmpeg 的位置，未设由定位器查找 |
| `ATTESTKERN_FFPROBE_PATH` | 工具 A | [ffmpegLocator](../src/kernel/adapters/media/ffmpegLocator.ts) | 指定 ffprobe 的位置，未设由定位器查找 |
| `ATTESTKERN_GC_KEEP` | 运维 B | [maintenanceRunner](../src/kernel/maintenance/maintenanceRunner.ts) | 非负数覆盖维护基值 50，旧环境入口允许 0 |
| `ATTESTKERN_GC_MAX_AGE_DAYS` | 运维 B | [maintenanceRunner](../src/kernel/maintenance/maintenanceRunner.ts) | 正数覆盖维护基值 90 天 |
| `ATTESTKERN_GC_MAX_BYTES` | 运维 B | [maintenanceRunner](../src/kernel/maintenance/maintenanceRunner.ts) | 正数覆盖维护基值 4294967296 字节 |
| `ATTESTKERN_HF_ENDPOINT` | 上下文 A | [transformersEmbeddingAdapter](../src/kernel/adapters/embedding/transformersEmbeddingAdapter.ts) | 模型下载地址优先于 HF_ENDPOINT |
| `ATTESTKERN_HOME` | 启动 A | [attestHome](../src/kernel/util/attestHome.ts) | 指定数据根目录，影响令牌文件等路径 |
| `ATTESTKERN_INTENT_POLICY` | 安全 B | [configSnapshotComposer](../src/kernel/composition/configSnapshotComposer.ts) | off、shadow、enforce，缺省 shadow，未知档位启动拒绝 |
| `ATTESTKERN_LOG_LEVEL` | 观测 B | [logger](../src/kernel/util/logger.ts) | 缺省 info，转为小写后选择级别 |
| `ATTESTKERN_LONG_HORIZON` | 核心 B | [longHorizonCoordinator](../src/kernel/autonomy/longHorizonCoordinator.ts) | 1 开，0 关，其他按任务复杂度判断 |
| `ATTESTKERN_LONG_HORIZON_TASK` | 核心 A | [longHorizonCoordinator](../src/kernel/autonomy/longHorizonCoordinator.ts) | 合法任务标识优先，否则由会话 ID 生成 |
| `ATTESTKERN_LONG_HORIZON_VERIFY` | 核心 A | [longHorizonCoordinator](../src/kernel/autonomy/longHorizonCoordinator.ts) | 可选验证命令，缺省无外加命令 |
| `ATTESTKERN_MAINTENANCE` | 运维 B | [maintenanceRunner](../src/kernel/maintenance/maintenanceRunner.ts) | off、0、false 禁用维护，否则开启 |
| `ATTESTKERN_MAINTENANCE_INTERVAL_HOURS` | 运维 B | [maintenanceRunner](../src/kernel/maintenance/maintenanceRunner.ts) | 有效环境值可覆盖巡检基值 6 小时 |
| `ATTESTKERN_MCP_ALLOW_TOOL_CHANGES` | 宿主 B | [mcpToolIntegrity](../src/protocols/mcp/mcpToolIntegrity.ts) | 显式参数优先，1 允许工具变化，缺省拒绝变化 |
| `ATTESTKERN_MCP_ALLOWLIST` | 宿主 B | [mcpGateway](../src/protocols/mcp/mcpGateway.ts) | 服务器白名单，受网关配置约束 |
| `ATTESTKERN_MCP_PROTOCOL` | 宿主 C | [mcpProtocolNegotiator](../src/protocols/mcp/mcpProtocolNegotiator.ts) | 客户端缺省 stateless-v2，仅支持 2026-07-28，其他非空值报错 |
| `ATTESTKERN_MCP_REQUEST_STATE_SECRET` | 宿主 A | [mcpInputRequiredService](../src/protocols/mcp/mcpInputRequiredService.ts) | 显式密钥 > 环境 > 进程生成的随机值 |
| `ATTESTKERN_MCP_SERVE_PROTOCOL` | 宿主 B | [mcpServeRunner](../src/protocols/mcpBridge/mcpServeRunner.ts) | 服务端 sdk 或 v2，其他值 auto |
| `ATTESTKERN_MCP_TOKENS_FILE` | 宿主 A | [mcpAuthProvider](../src/protocols/mcp/mcpAuthProvider.ts) | 显式令牌文件 > 由 homeDir 或 home 推导的位置 |
| `ATTESTKERN_MEMORY_FORGETTING` | 上下文 B | [fileLongTermMemory](../src/kernel/adapters/memory/fileLongTermMemory.ts) | 1 启用记忆间隔策略 |
| `ATTESTKERN_MEMORY_GOVERNANCE` | 上下文 B | [fileLongTermMemory](../src/kernel/adapters/memory/fileLongTermMemory.ts) | 存储构造参数优先，独立使用时 0 关闭，默认开启 |
| `ATTESTKERN_MODEL_REQUEST_TIMEOUT_MS` | 模型 B | [modelRequestGuard](../src/kernel/adapters/model/modelRequestGuard.ts) | 显式超时 > 有限环境数值 > 300000 ms。非正数关闭空闲超时 |
| `ATTESTKERN_NATIVE_TOKEN_ACCOUNTING` | 上下文 B | [ConfigSnapshotComposer](../src/kernel/composition/configSnapshotComposer.ts) | 显式值优先，环境值 1 或 true 开启原生计数 |
| `ATTESTKERN_NETWORK_ALLOW` | 安全 B | [shellCommandPolicy](../src/kernel/adapters/tool/shell/shellCommandPolicy.ts) | 存在时对网络程序触发附加检查，独立于 shell 白名单 |
| `ATTESTKERN_PLUGIN_REQUIRE_OS_SANDBOX` | 扩展 B | [remotePlugin](../src/kernel/plugin/worker/remotePlugin.ts) | 显式选项优先，缺省要求系统沙箱，0 关闭该要求 |
| `ATTESTKERN_PLUGIN_REQUIRE_SIGNATURE` | 扩展 B | [pluginSignature](../src/kernel/plugin/pluginSignature.ts) | 1 要求远程插件签名，安装时可显式加严，不能撤销注册表创建时的要求 |
| `ATTESTKERN_PLUGIN_WORKER_PERMISSION` | 扩展 B | [workerSpawnSpecBuilder](../src/kernel/plugin/worker/workerSpawnSpecBuilder.ts) | 默认启用，0 关闭。Worker 重启沿用原值 |
| `ATTESTKERN_PLUGIN_WORKER_SESSION` | 扩展 C | [workerSpawnSpecBuilder](../src/kernel/plugin/worker/workerSpawnSpecBuilder.ts) | 父进程写入会话，内部传输字段，无用户默认值 |
| `ATTESTKERN_PLUGIN_ENTRY` | 扩展 C | [workerSpawnSpecBuilder](../src/kernel/plugin/worker/workerSpawnSpecBuilder.ts) | 父进程写入插件入口，内部传输字段 |
| `ATTESTKERN_PLUGIN_NAME` | 扩展 C | [workerSpawnSpecBuilder](../src/kernel/plugin/worker/workerSpawnSpecBuilder.ts) | 父进程写入插件名称，内部传输字段 |
| `ATTESTKERN_PLUGIN_WORKER_MAX_FRAME_BYTES` | 扩展 C | [workerSpawnSpecBuilder](../src/kernel/plugin/worker/workerSpawnSpecBuilder.ts) | 父进程写入 PluginWorkerLimits.MAX_FRAME_BYTES |
| `ATTESTKERN_REGISTRY_URL` | 扩展 A | [pluginRegistry](../src/kernel/plugin/pluginRegistry.ts) | 显式 registryUrl > 环境 > DEFAULT_REGISTRY_URL |
| `ATTESTKERN_REPO_MAP_TTL_MS` | 上下文 B | [repoMapInjectorFactory](../src/kernel/composition/repoMapInjectorFactory.ts) | repoMapCache.repoMapTtlMs，非负数，允许小数，0 每次复核，缺省 30000 ms |
| `ATTESTKERN_REVIEW` | 核心 B | [runtime](../src/kernel/composition/runtime.ts) | off 或 0 关闭审查，缺省走审查装配 |
| `ATTESTKERN_REVIEW_MODEL` | 模型 B | [budgetModelAssembler](../src/kernel/config/budgetModelAssembler.ts) | 按名称匹配路由，未命中或创建失败则使用主模型 |
| `ATTESTKERN_SANDBOX_STRICT` | 安全 B | [corePortsAssembler](../src/kernel/config/corePortsAssembler.ts) | 1 要求可用沙箱，否则按平台能力降级 |
| `ATTESTKERN_SELF_VERIFY_TIMEOUT_MS` | 安全 B | [selfVerifyPolicy](../src/kernel/adapters/tool/verify/selfVerifyPolicy.ts) | 显式超时 > 环境毫秒数 > 300000 ms。启动要求有限数且至少 1 ms，小数向下取整 |
| `ATTESTKERN_SEMANTIC_RECALL` | 上下文 B | [semanticRecallConfigValidator](../src/kernel/config/semanticRecallConfigValidator.ts) | 显式 mode 优先，1 开启语义召回，默认文件为 off |
| `ATTESTKERN_SESSIONS_DIR` | 存储 A | [sessionStorageLocation](../src/kernel/maintenance/sessionStorageLocation.ts) | 可指定会话目录，缺省由存储定位器决定 |
| `ATTESTKERN_SHELL_POLICY` | 安全 B | [shellCommandPolicy](../src/kernel/adapters/tool/shell/shellCommandPolicy.ts) | 显式模式优先，环境 enforce 才强制，缺省 audit |
| `ATTESTKERN_SHELL_ALLOW` | 安全 B | [shellCommandPolicy](../src/kernel/adapters/tool/shell/shellCommandPolicy.ts) | 显式 allowPrograms 优先，环境补充允许列表 |
| `ATTESTKERN_SHELL_DENY` | 安全 B | [shellCommandPolicy](../src/kernel/adapters/tool/shell/shellCommandPolicy.ts) | 显式 denyPrograms 优先，环境补充拒绝列表 |
| `ATTESTKERN_SERVE_TOKEN` | 宿主 A | [serverAuthGuard](../src/kernel/security/serverAuthGuard.ts) | 服务鉴权令牌，缺省由监听地址与鉴权守卫决定能否启动 |
| `ATTESTKERN_SKILL_TRUSTED_KEY` | 扩展 A | [skillManifestGuard](../src/kernel/config/configError/skillManifestGuard.ts) | 指定技能信任密钥，缺省无此环境信任材料 |
| `ATTESTKERN_SSRF_STRICT` | 安全 B | [ssrfGuard](../src/kernel/security/ssrfGuard.ts) | 1 启用严格检查，出口策略也读取 |
| `ATTESTKERN_TMP_DIR` | 启动 A | [attestHome](../src/kernel/util/attestHome.ts) | 指定临时目录，缺省由 AttestHome 定位 |
| `ATTESTKERN_TOOL_DOMAIN_LOCKS` | 工具 B | [toolResourceGate](../src/kernel/core/toolResourceGate.ts) | 0 禁用工具资源域锁，缺省开启 |
| `ATTESTKERN_VEC_CACHE` | 上下文 A | [embeddingStackAssembly](../src/kernel/config/embeddingStackAssembly.ts) | 非空路径优先，缺省用默认向量缓存目录，指定目录不可用时停用缓存 |

### 限额表

[limits.json](../defaults/limits.json) 的 7 组 29 项均属 B 类。下表按 `limits` 下的相对路径列出。20 个条目的 `env` 由 [RuntimeLimits](../src/kernel/util/runtimeLimits.ts) 解析，显式覆盖 > 非空环境值 > 文件默认。非法值拒绝。实测 `http.maxConnections` 显式 31 且环境 53 时取 31，去掉显式值取 53。见[完整解析测试](../tests/unit/runtimeLimitsFullResolution.test.ts)与[连接数测试](../tests/unit/runtimeLimitsHttpConnections.test.ts)。

其余 9 项未在 JSON 声明环境键。其中 4 项由限额切片集中读取旧环境键。Shell 并发、两个队列上限和媒体并发按显式配置、环境、数据默认依次取值。非法显式值拒绝，旧环境值非整数或超出对应范围时告警并回退该项。维护清理参数按调用选项、传入的限额、维护环境值、数据默认依次取值。单独使用默认值的适配器不保证收到了用户覆盖。

| 相对路径 | 归属 | 默认值 | JSON 声明的环境键 | 核对位置 |
| --- | --- | --- | --- | --- |
| `http.headersTimeoutMs` | 宿主 | 30000 | `ATTESTKERN_HTTP_HEADERS_TIMEOUT_MS` | [runtimeLimits](../src/kernel/util/runtimeLimits.ts) 和[限额测试](#内核限额契约) |
| `http.requestTimeoutMs` | 宿主 | 60000 | `ATTESTKERN_HTTP_REQUEST_TIMEOUT_MS` | [runtimeLimits](../src/kernel/util/runtimeLimits.ts) 和[限额测试](#内核限额契约) |
| `http.maxConnections` | 宿主 | 2048 | `ATTESTKERN_HTTP_MAX_CONNECTIONS` | [mcpHttpServer](../src/protocols/mcp/mcpHttpServer.ts) |
| `http.maxBodyBytes` | 宿主 | 8388608 | `ATTESTKERN_HTTP_MAX_BODY_BYTES` | [runtimeLimits](../src/kernel/util/runtimeLimits.ts) 和[限额测试](#内核限额契约) |
| `http.staticCacheMaxEntries` | 宿主 | 64 | `ATTESTKERN_HTTP_STATIC_CACHE_MAX_ENTRIES` | [runtimeLimits](../src/kernel/util/runtimeLimits.ts) 和[限额测试](#内核限额契约) |
| `http.staticCacheMaxBytes` | 宿主 | 67108864 | `ATTESTKERN_HTTP_STATIC_CACHE_MAX_BYTES` | [runtimeLimits](../src/kernel/util/runtimeLimits.ts) 和[限额测试](#内核限额契约) |
| `preview.headersTimeoutMs` | 宿主 | 15000 | `ATTESTKERN_PREVIEW_HEADERS_TIMEOUT_MS` | [runtimeLimits](../src/kernel/util/runtimeLimits.ts) 和[限额测试](#内核限额契约) |
| `preview.requestTimeoutMs` | 宿主 | 30000 | `ATTESTKERN_PREVIEW_REQUEST_TIMEOUT_MS` | [runtimeLimits](../src/kernel/util/runtimeLimits.ts) 和[限额测试](#内核限额契约) |
| `preview.maxConnections` | 宿主 | 64 | `ATTESTKERN_PREVIEW_MAX_CONNECTIONS` | [runtimeLimits](../src/kernel/util/runtimeLimits.ts) 和[限额测试](#内核限额契约) |
| `media.processConcurrency` | 工具 | 4 | — | [mediaStackAssembler](../src/kernel/config/mediaStackAssembler.ts) |
| `tools.webFetchTimeoutMs` | 工具 | 30000 | `ATTESTKERN_WEB_FETCH_TIMEOUT_MS` | [webFetchTool](../src/kernel/adapters/tool/web/webFetchTool.ts) |
| `tools.webFetchMaxBytes` | 工具 | 200000 | `ATTESTKERN_WEB_FETCH_MAX_BYTES` | [webFetchTool](../src/kernel/adapters/tool/web/webFetchTool.ts) |
| `tools.shellConcurrency` | 工具 | 8 | — | [workspaceTools](../src/kernel/composition/tools/workspaceTools.ts) |
| `tools.shellQueuePerSession` | 工具 | 64 | — | [workspaceTools](../src/kernel/composition/tools/workspaceTools.ts) |
| `tools.shellQueueTotal` | 工具 | 256 | — | [workspaceTools](../src/kernel/composition/tools/workspaceTools.ts) |
| `browser.actionTimeoutMs` | 工具 | 10000 | `ATTESTKERN_BROWSER_ACTION_TIMEOUT_MS` | [playwrightBrowserSession](../src/kernel/adapters/browser/playwrightBrowserSession.ts) |
| `browser.loadTimeoutMs` | 工具 | 30000 | `ATTESTKERN_BROWSER_LOAD_TIMEOUT_MS` | [browserSession](../src/kernel/adapters/browser/browserSession.ts) |
| `browser.commandTimeoutMs` | 工具 | 20000 | `ATTESTKERN_BROWSER_COMMAND_TIMEOUT_MS` | [cdpClient](../src/kernel/adapters/browser/cdpClient.ts) |
| `browser.connectTimeoutMs` | 工具 | 15000 | `ATTESTKERN_BROWSER_CONNECT_TIMEOUT_MS` | [cdpClient](../src/kernel/adapters/browser/cdpClient.ts) |
| `browser.launchTimeoutMs` | 工具 | 30000 | `ATTESTKERN_BROWSER_LAUNCH_TIMEOUT_MS` | [chromeProcess](../src/kernel/adapters/browser/chromeProcess.ts) |
| `browser.probeTimeoutMs` | 工具 | 5000 | `ATTESTKERN_BROWSER_PROBE_TIMEOUT_MS` | [browserAvailability](../src/kernel/adapters/browser/browserAvailability.ts) |
| `browser.idleCloseMs` | 工具 | 180000 | `ATTESTKERN_BROWSER_IDLE_CLOSE_MS` | [browserActTool](../src/kernel/adapters/tool/browser/browserActTool.ts) |
| `lsp.requestTimeoutMs` | 工具 | 15000 | `ATTESTKERN_LSP_REQUEST_TIMEOUT_MS` | [lspJsonRpcConnection](../src/kernel/adapters/lsp/lspJsonRpcConnection.ts) |
| `lsp.diagnosticsTimeoutMs` | 工具 | 5000 | `ATTESTKERN_LSP_DIAGNOSTICS_TIMEOUT_MS` | [lspProcessAdapter](../src/kernel/adapters/lsp/lspProcessAdapter.ts) |
| `maintenance.keepNewest` | 运维 | 50 | — | [maintenanceRunner](../src/kernel/maintenance/maintenanceRunner.ts) |
| `maintenance.maxAgeDays` | 运维 | 90 | — | [maintenanceRunner](../src/kernel/maintenance/maintenanceRunner.ts) |
| `maintenance.maxBytes` | 运维 | 4294967296 | — | [maintenanceRunner](../src/kernel/maintenance/maintenanceRunner.ts) |
| `maintenance.tmpOlderThanMs` | 运维 | 86400000 | — | [temporaryFileSweep](../src/kernel/maintenance/temporaryFileSweep.ts) |
| `maintenance.intervalHours` | 运维 | 6 | — | [maintenanceRunner](../src/kernel/maintenance/maintenanceRunner.ts) |

### 代码中单独定义的名称

| 额外固定名称 | 归属 | 读取、声明或写入点 | 默认与用途 |
| --- | --- | --- | --- |
| `ATTESTKERN_SERVE_HOST` | 宿主 A | [serverAuthGuard](../src/kernel/security/serverAuthGuard.ts) | `HOST_ENV` 只声明键名。绑定地址由调用方选择，内核守卫的回环默认值为 `127.0.0.1` |
| `ATTESTKERN_REASONING_POLICY` | 模型 B | [策略键](../src/contracts/ports/model/reasoningEffort.ts) 与 [reasoningBudget](../src/kernel/core/turn/reasoningBudget.ts) | off 关闭推理预算调节，默认 balanced，去除首尾空白后忽略大小写 |
| `ATTESTKERN_MEDIA_PROCESS_CONCURRENCY` | 工具 B | [runtimeLimitsSlice](../src/kernel/config/schema/runtimeLimitsSlice.ts) → [runtimeLimits](../src/kernel/util/runtimeLimits.ts) | 显式配置优先，缺省 4，主装配路径也读取该环境键 |
| `ATTESTKERN_MEDIA_MAX_FRAMES` | 工具 B | [mediaConfigResolver](../src/kernel/config/mediaConfigResolver.ts) | 显式优先，缺省 8 帧 |
| `ATTESTKERN_MEDIA_MAX_DIMENSION` | 工具 B | [mediaConfigResolver](../src/kernel/config/mediaConfigResolver.ts) | 显式优先，缺省最大边 1024 |
| `ATTESTKERN_MEDIA_TIMEOUT_MS` | 工具 B | [mediaConfigResolver](../src/kernel/config/mediaConfigResolver.ts) | 显式优先，缺省 120000 ms |
| `ATTESTKERN_REGISTRY_MAX_RESPONSE_BYTES` | 扩展 B | [registryTransportFactory](../src/kernel/plugin/registryTransportFactory.ts) | 注册表创建时固定索引与包下载的响应上限，缺省 16777216 字节 |
| `ATTESTKERN_SHELL_CONCURRENCY` | 工具 B | [runtimeLimitsSlice](../src/kernel/config/schema/runtimeLimitsSlice.ts) → [runtimeLimits](../src/kernel/util/runtimeLimits.ts) | 显式优先，宽松解析，缺省 8 |
| `ATTESTKERN_SHELL_QUEUE_PER_SESSION` | 工具 B | [runtimeLimitsSlice](../src/kernel/config/schema/runtimeLimitsSlice.ts) → [runtimeLimits](../src/kernel/util/runtimeLimits.ts) | 显式优先，缺省每会话 64 |
| `ATTESTKERN_SHELL_QUEUE_TOTAL` | 工具 B | [runtimeLimitsSlice](../src/kernel/config/schema/runtimeLimitsSlice.ts) → [runtimeLimits](../src/kernel/util/runtimeLimits.ts) | 显式优先，缺省总计 256 |
| `ATTESTKERN_OTLP_SERVICE_NAME` | 观测 A | [traceExporterAssembly](../src/kernel/observability/traceExporterAssembly.ts) | 追踪服务名，缺省 attestkern |
| `ATTESTKERN_VAULT_KEY` | 安全 A | [cryptoVault](../src/kernel/adapters/vault/cryptoVault.ts) | 默认主密钥环境入口，先于文件来源，可改键名 |
| `ATTESTKERN_LANDLOCK_HELPER` | 安全 A | [linuxLandlockSandbox](../src/kernel/adapters/sandbox/linuxLandlockSandbox.ts) | 指定可执行程序，缺失时该隔离后端不可用 |
| `ATTESTKERN_MEMORY_KEY` | 上下文 A | [aesGcmTextCodec](../src/kernel/adapters/memory/aesGcmTextCodec.ts) | 记忆密钥环境入口优先于密钥文件，可改键名 |

另有 [EnvVault](../src/kernel/adapters/vault/envVault.ts) 使用的动态凭据前缀 `ATTESTKERN_CRED_`，调用方可指定其他前缀。它属于安全域 A 类，按前缀单列，不计入固定名称。

## 默认文件

下表路径均相对 defaults。核对了 [BuiltinDefaults](../src/kernel/util/builtinDefaults.ts) 的按名读取、专用加载器、脚本和测试。横线表示未找到直接读取位置。

| 默认文件 | 归属 | 读取或使用位置 | 作用 |
| --- | --- | --- | --- |
| [a2a.json](../defaults/a2a.json) | 宿主 B | [a2aHost](../src/kernel/composition/a2aHost.ts) | A2A 服务默认值，显式 defaults 优先 |
| [ag-ui-conformance-baseline.json](../defaults/ag-ui-conformance-baseline.json) | 门禁 C | [协议测试](../tests/unit/agUiConformanceVerifier.test.ts) → [agUiConformanceVerifier](../src/protocols/agui/agUiConformanceVerifier.ts) | 测试加载协议一致性基线，验证器由宿主注入数据 |
| [bootstrap-texts.json](../defaults/bootstrap-texts.json) | 展示 D | [bootstrapTexts](../src/kernel/util/bootstrapTexts.ts) | 启动期提示文本 |
| [capflow-policy.json](../defaults/capflow-policy.json) | 安全 B | [capflowPolicy](../src/kernel/security/capflowPolicy.ts) | 信息流规则，检查外部 policyPath |
| [child-process-environment.json](../defaults/child-process-environment.json) | 安全 B | [childProcessEnvironment](../src/kernel/config/childProcessEnvironment.ts) | 构建子进程环境的基础规则 |
| [conformance-baseline.json](../defaults/conformance-baseline.json) | 门禁 C | [conformanceRun](../scripts/conformanceRun.ts) | 协议一致性比较基线 |
| [conformance-baseline.template.json](../defaults/conformance-baseline.template.json) | 门禁 C | — | 基线模板，未见运行时读取 |
| [convergence-budget.json](../defaults/convergence-budget.json) | 门禁 B | [convergenceCheck](../scripts/convergenceCheck.ts) | 架构收敛预算 |
| [effect-allowlist.json](../defaults/effect-allowlist.json) | 门禁 C | [boundaryCheck](../scripts/boundaryCheck.ts) | 副作用边界例外 |
| [egress-proxy.json](../defaults/egress-proxy.json) | 安全 B | [egressProxy](../src/kernel/adapters/sandbox/egressProxy.ts) | 出口代理基础参数 |
| [endpoints.json](../defaults/endpoints.json) | 模型 A | [endpointDefaults](../src/kernel/util/endpointDefaults.ts) | 服务端点及适配器默认地址 |
| [god-class-budget.json](../defaults/god-class-budget.json) | 门禁 B | [godClassCheck](../scripts/godClassCheck.ts) | 类职责检查的预算 |
| [harness-texts.json](../defaults/harness-texts.json) | 展示 D | [harnessTexts](../src/kernel/core/harnessTexts/harnessTexts.ts) | 核心提示和运行文案 |
| [impure-static-allowlist.json](../defaults/impure-static-allowlist.json) | 门禁 C | [impureStaticCheck](../scripts/impureStaticCheck.ts) | 按名称核对静态成员例外 |
| [injection-snapshot.json](../defaults/injection-snapshot.json) | 评估 C | — | 注入样例快照，只定位到注释引用，未确认自动执行 |
| [interjection.json](../defaults/interjection.json) | 核心 D | [interjectionLexicon](../src/kernel/core/steering/interjectionLexicon.ts) | 插话词表，支持配置覆盖 |
| [kernel/calibratedAutonomy.json](../defaults/kernel/calibratedAutonomy.json) | 安全 B | [calibratedAutonomyConfigValidator](../src/kernel/config/calibratedAutonomyConfigValidator.ts) | 校准参数与分级阈值 |
| [kernel/context-policy.json](../defaults/kernel/context-policy.json) | 上下文 B | [contextPolicyConfigValidator](../src/kernel/config/contextPolicyConfigValidator.ts) | 上下文策略基值 |
| [kernel/retrieval-context.json](../defaults/kernel/retrieval-context.json) | 上下文 B | [retrievalContextConfigValidator](../src/kernel/config/retrievalContextConfigValidator.ts) | 检索注入策略基值 |
| [kernel/riskScorer.json](../defaults/kernel/riskScorer.json) | 安全 B | [toolRiskScorer](../src/kernel/security/toolRiskScorer.ts) | 工具风险分值与权重 |
| [kernel/semantic-recall.json](../defaults/kernel/semantic-recall.json) | 上下文 B | [semanticRecallConfigValidator](../src/kernel/config/semanticRecallConfigValidator.ts) | 语义召回基值，另有环境入口 |
| [limits.json](../defaults/limits.json) | 启动 B | [runtimeLimits](../src/kernel/util/runtimeLimits.ts) | 七组限额，逐项见限额表 |
| [memory-directory.json](../defaults/memory-directory.json) | 工具 B | [memoryDirectoryTool](../src/kernel/adapters/tool/memory/memoryDirectoryTool.ts) | 记忆目录容量 |
| [offpath-policy.json](../defaults/offpath-policy.json) | 门禁 C | [offPathCheck](../scripts/offPathCheck.ts) | 检查绕开主路径的调用 |
| [pricing.json](../defaults/pricing.json) | 模型 B | [routePricing](../src/kernel/adapters/model/routePricing.ts) | 路由未定价时查基础价目 |
| [providers.json](../defaults/providers.json) | 模型 A | [providerPresets](../src/kernel/config/providerPresets.ts) | 内建供应商预设，可扩展 |
| [report-texts.json](../defaults/report-texts.json) | 展示 D | [reportTexts](../src/kernel/util/reportTexts/reportTexts.ts) | 报告文案 |
| [routine-scheduler.json](../defaults/routine-scheduler.json) | 扩展 B | [routineScheduler](../src/kernel/automation/routineScheduler.ts) | 定时任务调度默认值 |
| [rpc-protocol-limits.json](../defaults/rpc-protocol-limits.json) | 宿主 C | [rpcProtocolSchema](../src/kernel/protocol/rpcProtocolSchema.ts) | 协议结构与长度约束 |
| [skills/harness-core.json](../defaults/skills/harness-core.json) | 扩展 D | — | 随包技能语料，宿主可作为 skills 提供，未确认自动安装 |
| [ssrf.json](../defaults/ssrf.json) | 安全 B | [ssrfPolicy](../src/kernel/security/ssrfPolicy.ts) | 地址与出站访问限制的基础策略 |
| [tool-exposure.json](../defaults/tool-exposure.json) | 工具 B | [toolExposureLexicon](../src/kernel/context/toolExposureLexicon/toolExposureLexicon.ts) | 工具暴露匹配词表 |
| [tool-param-texts.json](../defaults/tool-param-texts.json) | 展示 D | [toolDefinitionTexts](../src/kernel/util/toolDefinitionTexts.ts) | 工具参数说明 |
| [tool-result-texts.json](../defaults/tool-result-texts.json) | 展示 D | [toolResultTexts](../src/kernel/adapters/tool/toolResultTexts.ts) | 工具结果展示文案 |
| [tool-texts.json](../defaults/tool-texts.json) | 展示 D | [toolDefinitionTexts](../src/kernel/util/toolDefinitionTexts.ts) | 工具定义说明 |
| [v8-ignore-index.json](../defaults/v8-ignore-index.json) | 门禁 C | [v8IgnoreIndex](../scripts/v8IgnoreIndex.ts) | 覆盖率排除项索引 |

## 旧键兼容

已移除旧键别名映射。启动解析、bundle 补丁和工作区信任过滤只接受规范配置键；旧 snake_case/kebab-case 键按未知键 fail-closed 报错，文件往返只写规范键。逐键负例见[配置归一化测试](../tests/coverage/config/configValidation.test.ts)与[信任过滤测试](../tests/coverage/config/workspaceTrust.test.ts)。

## 启动拒绝与来源

[SDK 输入](../src/kernel/bootstrap/attestConfigInput.ts)按可写字段检查，派生字段、拼错的键、无效类型和安全档位返回 `CONFIG_ERROR`。注入端口保留实例，文件同形段复用文件校验器。SDK 的 `config` 与直接调用 `ConfigFactory.build` 的内部重建路径分开。缺省时的审计、效果日志和 CTA 只在 SDK 装配时确定。

- 安全开关仅接受各自的合法形式。来源护栏保留布尔字符串和 0/1 转换，工具暴露档位沿用去空白与小写转换，旧 `.agents` 开关只有 `1` 授权，历史字符串 `true` 明确不授权。意图策略、命令策略、SSRF、沙箱与代理开关配置错误时拒绝启动。
- [启动校验](../src/kernel/config/runtimePolicyResolver.ts)还检查记忆准入、间隔重复和嵌入预热的 0/1 开关，以及浏览器、推理档位、出站端口和两种超时。独立调用模型和自检的超时解析方法仍保留原回退规则。
- 宽松数字兼容仅用于非安全的循环时长、技能与输出长度、回合软硬令牌数、上下文窗口、仓库地图 TTL、向量批量和限额表外的四项旧并发键。无效时记录键名、来源 `env` 和生效来源 `default`，不写输入内容。限额表声明的环境键仍严格拒绝。空值、取整和 0 的含义按各自条目保留。
- [包外测试](../tests/contract/sdkPackage.test.ts)复核 `config.resolved` 的步数、审计、效果日志、CTA 和意图策略以及来源。摘要不包含原始环境、密钥、端口、路径或主体。运行中沿用冻结策略，续跑或分叉时将已有策略快照与本次策略比较，变化时写 `config.policy.updated`，仅含触发方式及前后摘要。保持审计记录和签名字节格式不变。

## 适配器环境读取复核

2026-12-24 复核 `src` 中的 `adapterEnvironment` 调用，去掉一行说明性注释。`current()`、`raw(...)`、`childProcess()` 和 `scopedValue(...)` 分别有 53、8、7、2 处。前两项可用于装配期读取，[最后一项](../src/kernel/config/kernelEnv.ts)只读显式异步上下文，缺失时不会读取进程环境。以下按值的生效时间区分。

| 读取范围 | 生效时间与验证 |
| --- | --- |
| [注册表](../src/kernel/plugin/pluginRegistry.ts)、[传输工厂](../src/kernel/plugin/registryTransportFactory.ts) | 构造注册表时从同一环境取地址和响应上限，索引与包共用传输实例。[测试](../tests/coverage/wave2/plugin-media/registrySourcesShared.test.ts)覆盖默认、非法、超限和环境切换。直接调用旧静态方法只固定本次请求。 |
| [启动](../src/kernel/bootstrap/attestKernelAssembler.ts)、[配置](../src/kernel/config/configFactory.ts)、[运行时](../src/kernel/composition/runtime.ts)、[插件加载](../src/kernel/config/pluginStackAssembler.ts) | 建立或恢复环境快照。`runtimeLimits`、`endpointDefaults`、`traceExporterAssembly`、`webSearchProviders` 等已有显式环境参数，独立入口仍可取默认环境。迁移新调用时传入本次启动值。 |
| 出站与浏览器 | [抓取](../tests/coverage/wave3/tools/webFetchTool.coverage.test.ts)和[浏览器](../tests/unit/config/adapterPolicySnapshot.test.ts)各自保存主机、端口和私网策略。严格模式优先于显式放行。重定向、导航、子请求及延后创建的 CDP 和 Playwright 会话复用本工具的策略。单次调用出站检查或静态 SSRF 默认值仍以当次输入为准。 |
| Shell、审批与沙箱 | [实例测试](../tests/unit/config/adapterPolicySnapshot.test.ts)覆盖空网络名单、Landlock 路径和容器后端延后构造。Shell 的额外限制取决于是否配置网络名单。沙箱能力和 helper 是否可执行仍在使用时探测。意图档位在启动时解析，[问答工具](../tests/integration/resumeKernel.test.ts)保留显式调用限制。 |
| 插件 | 装载方传入本次启动允许的来源。[签名要求](../tests/coverage/adapters/pluginRegistryProfile.test.ts)、[系统沙箱](../tests/coverage/wave2/plugin-media/remotePlugin.test.ts)和[Worker 权限](../tests/coverage/wave2/plugin-media/pluginWorkerSupervisor.test.ts)在创建相应实例时确定。安装可加严签名要求，重启不重读进程权限开关。 |
| 超时、记忆与推理 | 模型守卫在构造时确定超时，[候选验证](../tests/unit/patchCandidatesToolContract.test.ts)即使延后探测测试命令也沿用原超时。[记忆存储](../tests/unit/config/envSnapshotInjection.test.ts)优先采用配置，辅助推理在创建目标检查、记忆提取、审批及评审实例时确定。嵌入装配已有显式环境参数。日志级别和命中率阈值在各自构造时确定，共用日志实例仍是进程级。 |
| 子进程与平台 | `cliWorker`、`verifyCommandRunner`、`gitWorkspaceSnapshot`、`shellChildEnv`、`spawnMediaProcessRunner`、`chromeProcess`、`lspJsonRpcConnection` 使用子进程投影。保留解释器、系统目录与启动参数的按需读取。Worker 仅投影现有系统路径和协议字段。 |
| 凭据、路径与探测 | `envVault`、`cryptoVault`、`aesGcmTextCodec`、`geminiModel` 在凭据边界处理，不把秘密写入配置摘要。主机路径与能力由 `portablePath`、`attestHome`、`dpapi`、`attestCliLocator`、`sandboxCommandProbe`、`linuxLandlockSandbox`、`ptyCapability`、`chromeLocator`、`browserAvailability` 负责。维护和评测入口为 `sessionStorageLocation`、`maintenanceRunner`、`longTaskRunPlan`。 |

## 内核限额契约

[启动快照](../src/kernel/composition/configSnapshotComposer.ts)按字段解析 `limits`。显式配置优先，其次是环境变量，最后使用[默认值](../defaults/limits.json)。

- [启动快照测试](../tests/unit/config/configSnapshotComposer.test.ts)逐项检查 HTTP 的两项超时、请求体大小、静态缓存条数与字节数，以及预览的两项超时和连接数。这 8 项都覆盖了环境变量生效和越界拒绝。测试还用 HTTP 请求体大小和预览连接数验证显式配置优先。
- [包外契约测试](../tests/contract/sdkPackage.test.ts)在独立进程中运行[配置用例](../tests/fixtures/sdk-consumer/config.mjs)，验证 SDK 拒绝越界的 HTTP 连接数、请求体大小和预览连接数。
- [HTTP 连接数](../src/protocols/mcp/mcpHttpServer.ts)另有内核消费者，不计入上述 8 项。这些契约只验证内核交给调用方的值和错误，未验证服务端的真实超时、请求拒绝、缓存逐出或预览连接控制。

## 保留范围与移除条件

- 能力来源路径 `capability.sources` 按[现有契约](../src/contracts/ports/config/capabilityConfig.ts)只做字符串数组校验、复制和透传。扩展模块接入签名资产包目录并验证来源与信任策略后，再登记实际读取点。
- 宿主维护文件选择项，包括 locale、chatMode、pluginProfile。`ResolvedConfig.crispr` 未消费的可选类型和旧配置别名已删除；内核从未据此装配编辑器。
- 一致性基线模板、注入快照和随包技能语料由门禁、测试与扩展维护者分别确认替代数据、打包清单及外部引用后才可删除。保留全部默认文件，特别是沙箱、出站策略、能力流、风险和信任配置。默认提权拒绝，显式指定长期记忆落盘路径时默认加密，子任务并发和步数缺省为 16 和 200。

## 如何复核

1. 从三个配置接口按直接成员取名，将文件字段与 [CONFIG_FILE_GROUPS](../src/kernel/config/configFileCodec.ts) 双向比对，单独列出可校验却无法读写的键。
2. 对照 ENV、ENV_MAP、运行时端口、限额数据中的 env 属性和源码固定键。沿装配器查到功能代码，分开记录内部进程传输、仅声明与实际读取。
3. 遍历 defaults 下的 JSON，对照直接加载、按名称装载和脚本引用。修改字段时同时复查相关测试列及需要宿主确认的项目。
4. 运行 `npm run docs:config:check` 与 `npm run config:consumer:check` 复查已有切片文档与消费约束。后者同时检查本表、三个接口、文件分组、旧键、环境映射、限额和默认文件。直接读取与经装配转换的消费链分开列出。测试链接证明可定位到相关测试，实际行为须运行对应测试验证。
