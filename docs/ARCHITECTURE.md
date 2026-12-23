# 架构（AttestKernel）

> AttestKernel 由宿主装配，模型、工具、存储和策略通过端口接入。
> 按责任查找源码、配置和测试，请看[模块手册](modules/README.md)。逻辑归属见 [ADR-001](adr/ADR-001-module-map-and-core-isolation.md)。
>
> `npm run boundary:check` 检查源码规则，`npm run arch:check` 核对文件图、[模块依赖矩阵](#模块依赖矩阵)和存量明细。
> `npm run arch:update` 刷新本文快照，只能移除已修复的存量记录。

## 1. 源码分层与依赖方向

```text
entry       src/*.ts           公开具名导出，顶层 SDK 由 src/index.ts 提供
kernel      src/kernel         主循环、组合根与能力实现，可使用 contracts 和 foundation
protocols   src/protocols      通过宿主端口调用能力，可使用 contracts 和 foundation
foundation  src/foundation     纯计算和基础值，禁止读取环境和执行 I/O
contracts   src/contracts      端口、类型和错误契约
```

| # | 规则 | 落点与判据 |
| - | ---- | ---------- |
| 1 | `contracts` 只能依赖 `contracts`，且零 `node:` 内建、零第三方包 | `scripts/boundaryCheck.ts` 规则 1/5/6；`scripts/archCheck.ts`（`contracts` 跨层边只许指向自己） |
| 2 | `protocols` 不得 import `kernel` 内部路径；取用内核能力只经公开 `HostFacade`/`AgentPort` 端口（组合根装配）；纯算法例外可直接 import `src/foundation/` | 同上规则 2：任何 `protocols → kernel` 内部边即红；`archCheck` 允许 `protocols → foundation` 与公开端口 |
| 3 | `kernel` 不依赖 `protocols`；例外仅组合根 `src/kernel/composition/`（装配层）与 `src/kernel/bootstrap/`（启动装配层）；MCP 桥已物理归位 `src/protocols/mcpBridge/` | 同上规则 3 |
| 4 | `src` 内不得出现 `apps/` 引用（应用层不在本仓） | 同上规则 4 |

`arch:check` 用 TypeScript 语法树提取导入和重导出，按实际文件和包公开入口解析目标。
`import type` 只计类型边。当前编译设置会保留 `import { type T }` 的空导入，所以它同时计入运行时图。
文件运行时环、跨层违规和核心对能力实现的引用必须为零。模块图分别检查运行时边和加入类型后的全部边。
历史引用按文件和类型比对，成环依赖按图及有向模块对比对。任何新增违规都会使检查和快照更新以退出码 1 结束。
具体归属与移除条件见 [ADR-001](adr/ADR-001-module-map-and-core-isolation.md#阶段-32-的模块检查)。

## 1.1 横切入口

| 入口 | 类 / 位置 | 纪律 |
| ---- | --------- | ---- |
| 配置 | `KernelEnv`、`ENV`、`ConfigSections` | `src` 中只有 `src/kernel/config/kernelEnv.ts` 可直接读取 `process.env`。变量名由 `ENV` 登记。`CONFIG_SECTION_KEYS` 将 `ResolvedConfig` 映射到只读分区，归属由 `tests/unit/configSections.test.ts` 校验。用 `npm run boundary:check` 和 `npm run drift:check` 检查越界读取。 |
| 工具副作用 | `StepToolExecutor`（`src/kernel/core/stepToolExecutor.ts`） | 经 `ToolGate` 审批和沙箱裁决，再检查授权与 CTA。拒绝和异常均需返回配对结果。 |
| 非工具副作用 | `EffectExecutor`（`src/kernel/core/effects/effectExecutor.ts`） | 长时程验证 / workflow 隔离提交统一走“裁决 → 审计 → 执行”；拒绝抛 `EffectDeniedError` |
| 会话 | `Session` + `SessionStateStore`（`src/kernel/core/session/`） | 身份 / 跨回合状态 / 回合计数 / close 生命周期 / 当前回合租约由 Agent 持有，无静态可变状态 |

工具调用走 `StepToolExecutor`，非工具副作用走 `EffectExecutor`。一次副作用只在所属路径裁决。

## 2. 组合根链路

```text
宿主
 └─ AttestKernel.create(input)（kernel/bootstrap/attestKernel.ts）
     ├─ AttestKernelAssembler.assemble
     │   ├─ 回执链 / 工作台 hub / 事件扇出（events、userResponder 指向它们）
     │   ├─ ConfigSnapshotComposer.apply → ConfigFactory.build → ResolvedConfig
     │   ├─ Runtime.createRuntime(config) → AttestRuntime
     │   ├─ new Agent(runtime) → 主循环
     │   └─ 插件 / MCP 客户端与服务端（可选，失败即整体失败）
     └─ new AttestKernel(parts)：runTask / resume / fork / cancel / close
```

- 启动装配器先应用 `moduleManifest.ts` 中登记的配置切片，再交给 `ConfigFactory.build` 装配。
  当前清单只覆盖模型访问与费用控制，其他配置继续使用原有校验。具体字段见 [API 配置表](API.md#4-配置)。
  `Runtime.createRuntime` 将 model/tools/storage/events/sandbox/approvals 登记进 `Container`，
  构造 `ToolGate`、`SupervisorKernel` 和台账；`runtime.config` 为只读事实源，`AttestKernel.config` 原样转发。
- 仅组合根可同时依赖端口与适配器；core/context 只认端口。分步接入见 `examples/headless.mjs`：
  `ConfigFactory.build` → `Runtime.createRuntime` → `new Agent(runtime)`，runtime 同时开放端口访问。
- 缺省 fail-closed：`MockModel` 不读凭据，`DenyApproval` 拒绝审批，沙箱探测 OS 隔离，
  `FAIL_CLOSED_ELEVATED_SANDBOX` 拒绝提权，未配置 MCP 时零连接。

## 3. 主循环

```text
Agent.runTask(prompt) → continueSession（同 sessionId 单飞 → hydrate → 开场注入）
 └─ runSessionTurn（SessionStateStore 会话状态）
    ├─ AgentStepAssembler.assemble（装配执行器）
    └─ TurnRunner.run（0..n 步）→ StepRunner.run
       ├─ StepContextBuilder.buildMessages（事件投影 + 可见工具）
       ├─ ModelPort.generate（AbortSignal 贯穿）
       └─ StepToolExecutor.run（ToolGate → 执行 → 事件记录）
```

- **回合策略（`TurnPolicy`）**：步数上限、token 预算（软/硬）、成本信封、失控护栏统一在
  `src/kernel/core/turn/turnPolicy.ts` 的 `TurnPolicy` 值对象；装配项按「策略 / 服务 / 完成判定」
  分组传入 `TurnRunnerOptions`，完成口径由 `TurnCompletionJudge` 裁决。
- **`StepToolExecutor`** 是工具调用的唯一落地链：`ToolGate`（审批 / 沙箱 / 计划态 / 监督否决 / 角色）
  → 资源域闸与并行调度 → 执行（语义等价时 native FFI 接管，否则 JS 实现；任何环节抛错都不回退重跑）
  → 结果管线 → 事件落流。门禁拒绝、解析失败、链路异常都要补录一条失败 `tool_result`。
- **事件**只经 `SessionRecorder` 写入 `AppendOnlyEventLog` 并广播；回执观察者挂在事件出口外层旁路签链，
  不改变消费者语义。

R1–R5 的执行路径与边界：

- **R1**：`agentResumeGate.ts` 校验挂起令牌；`resumeCommandResolver.ts` 还原命令，
  `AttestKernel.resumeSuspended` 以新 callId 重走工具门禁。跨进程恢复依赖持久 `StoragePort`。
- **R2**：`egressProxyLauncher.ts` 装配 `egressProxy.ts`，`ShellChildEnv.withEgressProxy` 注入代理。
  CONNECT 不终止 TLS；绝对 URI 转发才可注入主机凭证。OS 强制路由未实施，详见 OPERATIONS。
- **R3**：`memoryDirectoryTool.ts` 提供目录记忆；`TurnRunner` 收尾等待 `memoryConsolidator.ts`
  经 EffectExecutor 固化并审计，单批最多 500 事件、游标持久化。固化结果不注入模型上下文。
- **R4**：`mcpTaskDriver.ts` 将远端 task 接入真实工具执行，`mcpTaskLoop.ts` 统一轮询/超时/取消。
  SDK 与无状态客户端共用 `mcpToolConversation.ts`；MRTR 和任务输入均可经 R1 落盘恢复。
  `mcpStatelessClient.ts` 承接发现，`mcpSubscriptionHub.ts` 管订阅，`mcpTraceContext.ts` 传追踪上下文。
- **R5**：长任务入口将实际 run 送入 `timeHorizonMeter.ts`，结果进入 `reliabilityReport.timeHorizon`，
  行为基线按 tier 分桶；真实基线与配对报告保存在 bench/。humanMinutes 尚未标注，时间窗可靠率未验收。
- **R6**：`AttestKernel.serveA2a` → `a2aHost.ts` → `a2aHttpServer.ts` → `a2aTaskService.ts`
  → `AgentPort`；标准卡片验签、任务执行、挂起恢复、取消及关闭形成完整链路。
- **R9/R10**：在线与存档回退共用检索前缀；模型工具经长期记忆端口查询历史，历史索引不随当前视图剪枝丢失。

## 4. 生命周期与状态归属

| 层 | 持有者 / 生命周期 | 状态归属 | 收尾 |
| -- | ----------------- | -------- | ---- |
| 运行实例 | `AttestKernel` 与 `AttestRuntime` | 已解析配置、模型与工具端口、实例资源 | 宿主在 `finally` 中等待 `kernel.close()`，停止接收输入并等待在跑回合收尾 |
| 会话 | `AgentSessionRuntime` + `SessionStateStore`（Agent 实例持有，跨回合） | 前缀计量（`ContextPrefixMeter`）、工具暴露稳定集（`ToolPlanState`，跨回合只增） | 释放租约、刷新写入并保存事件，按会话回收状态 |
| 回合 | `TurnRunner`（每回合新建） | 预算累计与读数（逐步捕获）、完成判定状态（闸门 / reviewer / 待办）、成本信封基线 | `closeTurn` 产出 `TurnOutcome`（`steps` / `truncated` / `aborted` / `verificationState`），读数入 `AgentTurnFinalizer` 台账 |
| 步 | `StepRunner`（每回合新建） | 本步投影与实测：`usageOfLastStep` / `contextOfLastStep` / `toolCallsOfLastStep` | 事件经 recorder 落流；步级无跨回合状态 |

归属原则：**状态跟着它的最外层复用处走**。会话级状态若退回进程级静态表，Runtime 之间就不再隔离；
回合级状态若留到下一回合，失败回合的读数与基线就会污染下一步。`SessionStateStore` 因此没有静态可变状态，
每回合重新构造 `TurnRunner` 与 `StepRunner`，每步更新投影与用量。

上下文投影的归属也在步：`StepContextBuilder` 把事件日志投影成消息列表，压缩游标跨步复用、压缩本身
确定性（见 §6），工具 schema 预算按本轮可见集计算——投影是**步**的函数，不是全局状态。

## 5. 扩展点

| 想扩展 | 端口（契约） | 注入点 |
| ------ | ------------ | ------ |
| 模型厂商 | `ModelPort`（`src/contracts/ports/model/model.ts`） | `ConfigFactory.build({ model })`；`AttestKernel.create({ model })`（字符串快捷经 `defaults/providers.json` 预设） |
| 工具 | `ToolPort` / `ExtraTool` | `build({ tools, extraTools })` |
| 存储 | `StoragePort` | `build({ storage })`；`AttestKernel.create({ storage })` |
| 审批 / 提权 | `ApprovalPort` / `EscalationPort` | `build({ approvals, escalation })`；`create({ approvals })` |
| 沙箱 | `SandboxPort` | `build({ sandbox })`；`create({ sandbox })` |
| 事件 / UI | `EventPort` / `UserResponder` | `build({ events, userResponder })`；`create({ workbench })` 时再扇出一路 |
| 检索 | `RetrievalPort` / `EmbeddingPort` | `build({ retrieval, embedding })` |
| MCP | `McpConnectorPort` / `McpServerConfig` | `AttestKernel.create({ mcp: { connector }, mcpServers, mcpServe })` |

纪律：先定端口（`src/contracts/ports/`），再写实现（`src/kernel/` 或 `src/protocols/`）；新增公开符号
按 [ADR-004](adr/ADR-004-public-api-layering.md) 确定公开层级，通过 `npm run api:check` 核对稳定签名。新增能力应提供消费端契约测试。

## 6. 四个不变量

| 不变量 | 实现落点 | 判据 |
| ------ | -------- | ---- |
| 事件 append-only | `src/kernel/core/appendOnlyEventLog.ts`：只有 `append` / `hydrate` 追加；唯一删减是 `rewindTo`，只许向后截断，越界或非整数即抛错（不静默夹取） | `tests/contract/eventOrdering.test.ts`、`tests/property/hashEventLog.property.test.ts`、`tests/contract/replayDeterminism.test.ts` |
| `tool_call` 必配 `tool_result` | `src/kernel/core/loop/toolCallPairing.ts`（+ `toolCallStager.ts`）是唯一写入入口，按 callId 暂存、按模型调用序落流，异常出口补录失败结果 | `tests/unit/toolCallPairs.test.ts`、`tests/unit/toolCallStager.test.ts` |
| 压缩确定性 | `src/kernel/context/contextCompactor.ts` + `deterministicCompressor.ts`：同输入同字节输出，压缩状态可重建、可审计 | `tests/contract/compactionDeterminism.test.ts`、`tests/unit/compactionInvariant.test.ts` |
| 回执链线性 | `src/kernel/receipts/receiptChain.ts`：单 issuer、`seq` 连续、`previousReceiptHash` 指向前一条 `payloadHash`（创世为 64 个 `0`）；进程内互斥队列串行 append，载入即全链校验 | `tests/contract/receiptChain.test.ts`、`tests/contract/receiptTamper.test.ts`、`tests/unit/receiptChainBounded.test.ts` |

## 7. 目录导航

| 路径 | 内容 |
| ---- | ---- |
| `src/contracts` | 端口 / 类型 / 错误 / schema / 版本常量（叶子层，零实现） |
| `src/kernel/core` | `Agent` / `TurnRunner` / `StepRunner` / `StepToolExecutor` / `ToolGate` / 会话状态 / 循环护栏（`core/loop`、`core/session`、`core/steering`、`core/planning`） |
| `src/kernel/context` | 上下文组装、投影、压缩、token 估算、检索与 repo-map |
| `src/kernel/adapters` | 模型 / 存储 / 审批 / 沙箱 / 工具 / MCP / 记忆等端口实现 |
| `src/kernel/composition` | 组合根：`Runtime.createRuntime`（端口登记、`ToolGate`、监督内核）与 `ServiceKeys` |
| `src/kernel/config` | `ConfigFactory`（`ResolvedConfig` 唯一构造者）、配置校验、各栈装配 |
| `src/kernel/bootstrap` | `AttestKernel.create`、装配器与句柄类型（一次接入） |
| `src/kernel/receipts` | JCS 规范化、回执链、执行证书 / 审计包、锚定 |
| `src/protocols` | MCP / ACP / AG-UI 协议实现（只经公开 `HostFacade`/`AgentPort` 取内核能力） |
| `src/*.ts` | 公开子路径入口；`src/index.ts` 是唯一稳定面 |

<!-- arch:report:start -->
<!-- 本块由 `npm run arch:update` 生成；`npm run arch:check` 校验，勿手改。 -->

## 依赖图快照（机检）

| 层 | 文件 | 行 | 层内边 | 跨层边 |
| -- | ---- | -- | ----- | ------ |
| entry | 16 | 1,081 | 0 | 356 |
| contracts | 848 | 18,272 | 27 | 0 |
| foundation | 28 | 1,974 | 3 | 0 |
| kernel | 1993 | 167,653 | 2416 | 431 |
| protocols | 250 | 16,924 | 157 | 98 |

- 运行时依赖环：**0**（Tarjan SCC，`import type` 不计）
- 跨层违规：**0**
- runtime-core 具体依赖：**0**（含 `import type`；阶段4-d-7 / M3 硬门禁）
- 公开入口/根文件（`src/*.ts`，16 个）：`src/adaptersPublic.ts` · `src/agui.ts` · `src/attestError.ts` · `src/embed.ts` · `src/eval.ts` · `src/governance.ts` · `src/index.ts` · `src/maintenance.ts` · `src/mcp.ts` · `src/protocolsPublic.ts` · `src/receipts.ts` · `src/runtimePublic.ts` · `src/sandbox.ts` · `src/tools.ts` · `src/workbench.ts` · `src/workbenchView.ts`

### 模块依赖矩阵

每项为目标模块及运行时边数 / 类型边数。按源文件、目标文件和边类型去重，省略模块内依赖和零值。

| 来源 | 依赖目标（运行时 / 类型） |
| --- | --- |
| audit-receipts | context-memory (1 / 1) · contracts (14 / 277) · evaluation-ops (2 / 1) · extensions-autonomy (2 / 1) · foundation (1 / 0) · kernel-util (67 / 0) · policy-safety (14 / 2) |
| composition | audit-receipts (25 / 12) · context-memory (24 / 1) · contracts (47 / 284) · evaluation-ops (6 / 1) · extensions-autonomy (32 / 2) · foundation (1 / 0) · kernel-util (84 / 4) · model-access (13 / 5) · persistence (7 / 0) · policy-safety (37 / 1) · protocols-host (11 / 6) · runtime-core (29 / 3) · tools (102 / 12) |
| context-memory | composition (3 / 0) · contracts (14 / 93) · evaluation-ops (1 / 1) · foundation (6 / 0) · kernel-util (56 / 0) · runtime-core (1 / 0) |
| contracts | — |
| entry | audit-receipts (11 / 2) · composition (17 / 8) · context-memory (3 / 2) · contracts (3 / 43) · evaluation-ops (9 / 5) · extensions-autonomy (40 / 32) · foundation (1 / 0) · kernel-util (39 / 15) · model-access (13 / 10) · persistence (11 / 2) · policy-safety (27 / 13) · protocols-host (14 / 5) · runtime-core (15 / 8) · tools (7 / 4) |
| evaluation-ops | audit-receipts (3 / 3) · composition (5 / 0) · context-memory (3 / 0) · contracts (4 / 114) · foundation (2 / 0) · kernel-util (29 / 1) · model-access (1 / 1) · runtime-core (2 / 1) · tools (1 / 0) |
| extensions-autonomy | composition (11 / 1) · context-memory (7 / 0) · contracts (48 / 258) · foundation (1 / 0) · kernel-util (88 / 0) · persistence (3 / 0) · policy-safety (2 / 0) · protocols-host (1 / 0) · runtime-core (13 / 2) · tools (5 / 0) |
| foundation | contracts (0 / 19) |
| kernel-util | composition (9 / 0) · contracts (34 / 62) · evaluation-ops (0 / 1) · foundation (7 / 4) |
| model-access | composition (2 / 0) · contracts (27 / 38) · kernel-util (37 / 1) |
| persistence | audit-receipts (1 / 0) · contracts (5 / 23) · kernel-util (25 / 0) |
| policy-safety | audit-receipts (8 / 0) · composition (11 / 0) · contracts (26 / 237) · foundation (1 / 0) · kernel-util (48 / 1) · runtime-core (1 / 0) · tools (2 / 0) |
| protocols-host | audit-receipts (1 / 0) · composition (1 / 0) · contracts (68 / 276) · foundation (41 / 12) · kernel-util (5 / 0) · policy-safety (1 / 0) · runtime-core (1 / 0) |
| runtime-core | contracts (57 / 379) · foundation (46 / 7) · kernel-util (99 / 12) |
| tools | audit-receipts (1 / 0) · composition (16 / 2) · context-memory (6 / 0) · contracts (77 / 467) · extensions-autonomy (13 / 6) · kernel-util (226 / 4) · model-access (0 / 1) · policy-safety (4 / 1) · protocols-host (2 / 0) · runtime-core (6 / 0) |

- 含组合层和工具层，运行时有 1 个多模块强连通分量，涉及 audit-receipts、composition、context-memory、evaluation-ops、extensions-autonomy、kernel-util、model-access、persistence、policy-safety、protocols-host、runtime-core、tools。
- 含组合层和工具层，计入类型后有 1 个多模块强连通分量，涉及 audit-receipts、composition、context-memory、evaluation-ops、extensions-autonomy、kernel-util、model-access、persistence、policy-safety、protocols-host、runtime-core、tools。
- 只看能力模块，运行时有 1 个多模块强连通分量，涉及 audit-receipts、context-memory、evaluation-ops、extensions-autonomy、persistence、policy-safety、protocols-host、tools。
- 只看能力模块，计入类型后有 1 个多模块强连通分量，涉及 audit-receipts、context-memory、evaluation-ops、extensions-autonomy、persistence、policy-safety、protocols-host、tools。
- [存量明细](../scripts/module-dependencies.baseline.txt)含 939 条内部路径引用、111 条核心对既有工具层的引用、19 条基础层对契约类型的引用、120 条分图登记的成环模块边。

### 高扇入模块 Top 10

| 模块 | 入边 |
| ---- | ---- |
| `src/contracts/errors/attestError.ts` | 225 |
| `src/kernel/util/logger.ts` | 135 |
| `src/kernel/util/errorMessage.ts` | 116 |
| `src/contracts/ports/tool/toolNames.ts` | 89 |
| `src/kernel/config/kernelEnv.ts` | 66 |
| `src/kernel/util/shapeGuard/shape.ts` | 59 |
| `src/kernel/util/toolTexts.ts` | 52 |
| `src/kernel/util/harnessTexts/harnessTexts.ts` | 45 |
| `src/kernel/util/workspaceGuard.ts` | 28 |
| `src/foundation/errorMessage.ts` | 25 |
<!-- arch:report:end -->
