# ADR-007: runtime-core 具体依赖归零的三分法与门禁

- 状态：Proposed（2026-12-20）
- 决策者：架构负责人
- 关联：ARCHITECTURE_OPTIMIZATION_PLAN_2026-12.md §9.6 阶段4、§9 验收 M3；ADR-005 §Decision 3（模块依赖矩阵）；AGENTS.md §3 模块边界、§4 配置与硬编码
- 取代：无（细化 ADR-005 中「runtime-core 仅 foundation + 端口」的落地路径）

## Context

阶段 4-d 的目标是把 `src/kernel/core/**`（下称 runtime-core）对具体能力模块（config / security / context / receipts / adapters）的 import 归零，达成优化文档 M3 验收「core 到 config/security/receipts/context/adapters 的 import 0（`import type` 仅限公开端口类型）」。

经机械勘察（`analyzeCoreDeps.mjs` / `listCoreInternalImports.mjs` / `classifyM3Deps.mjs`），现状为：

- core → kernel 内部实现 import 共 **196 处**：util 108 / context 29 / security 28 / config 16 / 其余 15（governance 1、skill 3、observability 5、supervisor 2、retrieval 2、native 1、autonomy 1）。
- M3 硬指标范围（config/security/context/receipts/adapters）**72 处**：receipts + adapters 已为 0；config 16、security 28、context 28。
- 阶段 4-d-1（`760b742e`）、4-d-2（`802f4e21`）已把其中 36 处纯算法/纯类型/配置门面 retarget 到 foundation/contracts 真源，零行为变更。剩余 **63 处**（config 11 / security 24 / context 28）。

勘察中发现三处必须先裁决的事实，决定了「一刀切端口化」不可行：

1. **规范冲突**：现行 `boundary:check` 规则 8 明确要求「src 内只有 `kernel/config/kernelEnv.ts` 可读 `process.env`；其余走 `KernelEnv.*(ENV.xxx)`」。这与 M3「core 零 config import」直接冲突——KernelEnv 位于 config 目录，是现行规范**认可**的单入口，而非违规。
2. **存在同名/近义端口，但既非「已装配」也非「语义等价」**：初判 12 处实现类有对应端口（CapFlowPolicy→capFlowPort、ModelQueryRewriter→queryRewriterPort、ModelReranker→rerankPort、RetrievalContextSupply→retrievalContextPort、RepoMapInjector→repoMapContextEnginePort、ProjectInstructions→projectInstructionsLoaderPort、ContextTaint/TaintAttestationBuilder→stepUpPort、AutonomyCalibrator→calibratedAutonomyPort）。实施期代码核验推翻两个假设：①组合根**未装配**这些端口，5 处是 core 现场 `new`（见 §Decision 2 修正）；②`ContextTaint`/`TaintAttestationBuilder`/`AutonomyCalibrator` 的映射是**错误语义映射**——core 调的是静态方法（`ContextTaint.effectClassOf`/`accumulator`），而 `stepUpPort` 是实例方法 `authorize()`、`calibratedAutonomyPort` 是 `CalibrationFeed` 数据端口，方法集完全不覆盖，不能「切端口」。真正的可切端口只有 5 处 `new` 类对应的 5 个端口，且需先迁移装配职责。
3. **性质差异巨大**：剩余 63 处中，30 处是 static 方法调用、16 处是 `new` 实现类、10 处是实现类类型、9 处是值/常量引用。其中相当一部分（如 `EnforcementModeResolver.modeOf`、`PromptInjectionGuard.guardToolResult`、`ToolIntentPolicy.classify`、`ToolOutputTrust.fromToolName`、`SandboxDenial.isLikelySandboxDenied`）是**纯计算**，不含 I/O/env/可变状态；另一部分（`ContextTaint` 用 `node:crypto.createHash`、`ToolRiskScorer` 用 `readFileSync`、`DelegationChain` 用 `randomUUID`）依赖 node 内置，不能进「零 I/O」的 foundation。

另据 ADR-005 §Decision 3，门禁升级为「能力模块矩阵，runtime-core 仅 foundation + 端口」已列入计划，但 `archCheck.ts` 当前只做四层 + 文件环，尚无 core 具体依赖的机器规则——即 M3 验收目前**无法被机器判定**。

## Decision

采用**三分法**处置 runtime-core 的具体依赖，而非全部端口化：

### 1. 纯算法静态类 → 归 foundation（零行为变更优先）

判定标准：静态类的方法集合只依赖 contracts 类型 + foundation 纯算法 + 确定性标量运算，**不碰 I/O、env、时钟、随机、可变静态字段**。

- 候选：`EnforcementModeResolver`（仅 `modeOf`/`resolveInjectionDisposition`/`observes` 等标量解析）、`PromptInjectionGuard`（文本扫描）、`SandboxDenial`（错误文本分类）、`ToolOutputTrust`（工具名→信任级映射）、`ProvenanceTracker`（事件集合计算）。
- 归位前必须递归验证整条依赖链均在 foundation 或 contracts；任一环触及 `node:*` 或 kernel 实现即不具备归位资格，转第 3 类。
- 归位采用「实现迁 foundation + kernel 旧路径保留 thin facade（阶段 5 退役）」的既有模式（见 3.4-a），先 retarget core 的 import，再在后续包删除 facade。

### 2. 已有公开端口的实现类 → 切端口（含装配职责迁移）

对第 2 节列出的 12 处：core 的构造参数/字段类型从具体实现改为既有端口类型，调用点改为端口方法。**前提修正**：组合根未装配这些端口，须按下方勘察修正区分处置，不得假设「改类型即可」。

**实施期勘察修正（2026-12-20）**：原假设「组合根已装配」经代码验证**不成立**，12 处实为两种形态，须分别处置：

- **core 现场 `new` 具体类（5 处，装配责任在 core）**：`CapFlowPolicy`（agent.ts:203）、`ModelQueryRewriter`（agentStepAssembler.ts:135）、`ModelReranker`（:139）、`RetrievalContextSupply`（:122）、`RepoMapInjector`（stepContextBuilder.ts:82）。这些构造依赖运行时配置/policy/model，本质是组合根级装配却放在 core。处置：把装配逻辑（如 `buildRetrievalContext`）整体迁到组合根/模块 installer，core 只收端口实例。注意 `RetrievalContextSupply.encodeReport`/`renderTail` 是静态工具方法，core 也在使用，须一并归位（foundation 或端口的静态 companion），不得让 core 为调用静态方法而保留实现 import。
- **静态调用 / 类型引用（7 处）**：`ProjectInstructions`、`ContextTaint`、`TaintAttestationBuilder`、`AutonomyCalibrator` 等只调 static 方法或引用实现类类型。若经递归验证为纯计算，按第 1 类归 foundation；若依赖 node 内置，按第 3 类定义窄端口。

若某实现类除端口方法外还暴露 core 实际调用但端口未覆盖的方法，先在端口补该能力并给出实现（一次一个，带消费者契约测试），不得让 core 穿透回实现。

### 3. 读 env / 持状态 / 依赖 node 内置的类 → 端口化注入

判定标准：命中任一即归本类——直接读 `process.env`、持有可变静态状态、依赖 `node:crypto`/`node:fs`/`node:url` 等内置、或本身是跨步骤编排服务。

- **KernelEnv 与 env 读取**：裁决规范冲突——保留 `boundary:check` 规则 8 作为**组合根/适配器层**的约束（kernelEnv.ts 仍是全仓唯一 `process.env` 读取点），但把规则适用范围从「src」收紧为「组合根 + config/adapter 实现」；runtime-core 改为经注入的 env 快照读取。组合根已在 `runtime.ts:134-135` 装配 `flags: RuntimeFlags.fromProcess()` 与 `envSnapshot: Object.freeze({...KernelEnv.current()})`，core 侧把 `KernelEnv.current()` 的默认回落改为必填注入（缺省时 fail-closed 或显式测试夹具）。`KernelEnv.withSnapshot` 的 AsyncLocalStorage 是跨请求状态基础设施，随 env 端口一并移到组合根，core 不再直接引用。
- **复用并扩展既有端口**：`HostEnv`（current/raw/text/int/bool/childProcess）覆盖 env 读取；因 `resumeKernel.test.ts` 证明 env 隔离是**运行时 ALS 语义**（不可上移到启动期 configFactory），4-d-5 第一批给 `HostEnv` 扩展 `withSnapshot(env, fn)`，由 `DefaultHostFacade` 委托 `KernelEnv.withSnapshot`——仍是**单端口**，不新增平行 env 端口。`RuntimeFlagsPort`（已解析快照）覆盖运维旋钮。core 消费者按语义二选一：启动期旋钮走 `RuntimeFlagsPort`，运行期 env 读取/隔离走 `HostEnv`。`Agent` 已切到 `runtime.host.env.withSnapshot`（缺 host 时回退 KernelEnv 兼容直接构造的测试夹具，作为迁移债务，最终批删除）。
- **依赖 node 内置的安全类**（ContextTaint / ToolRiskScorer / ConformalEvidenceBuilder / DelegationChain）：不归 foundation，定义窄端口（如 taint 计算端口、风险评分端口），由组合根装配其实现；core 只认端口。不得为「归 foundation」把 `createHash` 包装成伪纯算法。
- **配置校验器**（ContextPolicyConfigValidator / RetrievalContextConfigValidator）：其 `resolve` 是「读配置段 + 校验」的启动期服务，端口化为 `configPolicyResolver` 端口，组合根注入解析结果；`ResolvedContextPolicy` 值对象移到 contracts/ports/config。

### 门禁落地（M3 可判定）

在 `archCheck.ts` 增加 runtime-core 具体依赖 fitness function：

- 规则：`src/kernel/core/**` 的静态 import 目标若落在 `src/kernel/{config,security,context,receipts,adapters,governance,skill,retrieval,native,supervisor,observability}/**` 即红；允许 `src/contracts/**` 与 `src/foundation/**`。
- `import type` 例外仅限指向 contracts/ports 的公开类型；指向上述实现目录（即使 `import type`）同样红。
- 采用「先报告不阻断、清零后转阻断」两阶段上线：先用 `--report` 输出当前清单核对规则无误，再在最后一批迁移完成时转为硬门禁，避免门禁先红导致无法增量提交。
- 同步收紧 `boundary:check` 规则 8 的适用范围为组合根/config/adapter 实现，并在 AGENTS.md / docs/BOUNDARY.md / docs/ARCHITECTURE.md 三处同步，消除与 M3 的表述冲突。
- 依 ADR-005 §Decision 4，此项属**风险指标收紧**，不得上调任何体量预算来放行。

### 迁移顺序（每批独立提交、独立全量 verify）

1. 4-d-4（已完成 `83031798`）：第 1 类纯算法归 foundation——递归验证后仅 SandboxDenial / TaskQueryDeriver 满足零 I/O 边界并归位；其余候选因依赖 contracts 具体值（TOOL_NAMES/AttestError）或 node:crypto/fs 不具备归位资格，转第 2/3 类。
2. 4-d-3：第 2 类 5 处现场 `new` 的装配职责迁移——把 `buildRetrievalContext` 等装配逻辑迁到组合根，core 只收端口；静态方法 companion（encodeReport/renderTail）随之归位。此项需改装配，非纯类型切换，风险高于初判。

   **实施勘验修正（2026-12-20，拆 a/b/c 三子包）**：
   - **4-d-3-a（`0cda18ab`）CapFlowPolicy**：configFactory 装配点本就单点构造共享实例（M100 树级台账 + seed 透传是承重路径，不可移）；故迁移形态为**删除 Agent 内兜底自建**（core→security 实现边清一项），组合根成为唯一装配点。wave6 的「自建兜底」覆盖测试改写为「组合根唯一装配点」表征测试。
   - **4-d-3-b（`415096f8`）检索供给三实现**：`RetrievalContextSupply`/`ModelQueryRewriter`/`ModelReranker` 是**每回合**装配（依赖会话记录器/压缩器），组合根无法预建——落点为**工厂端口** `RetrievalContextSupplyFactoryPort`（组合根捕获模型端口，按策略档位接入改写/精排），供给启用而工厂缺失 fail-closed `NOT_CONFIGURED`（与 3.2-b 审计工厂同课）。options/report 契约随迁 contracts 真源。
   - **静态 companion 归位勘验修正**：`encodeReport`/`renderTail` 未能按原计划归 foundation 或「端口的静态 companion」——前者依赖 contracts 运行时常量 `RETRIEVAL_SUPPLY_MARKER`（foundation 禁止运行时 import contracts），后者依赖 `HarnessTexts`（文案目录读盘）。归 `src/kernel/util/retrievalSupplyFormat.ts`（core 既有依赖层，实现类上不再保留这两个静态方法）。
   - **4-d-3-c（`d4408bdc`）RepoMapInjector**：构造上移 `AgentStepAssembler`（经 runtime 的 `RepoMapInjectorFactoryPort` 端口，deps 传已建实例 `repoMap`；组合根 runtime 与子代理运行时工厂双装配点，注入启用而工厂缺失 fail-closed），core 的 `RepoMapInjector.deriveQueryText` 静态调用切 foundation `TaskQueryDeriver.derive` 直连（同一委托，零行为）。`ContextProjectionDeps` 消费面同步收敛（repoMapContext/repoMapEnabled/embedding 换 repoMap）。
3. 4-d-5：KernelEnv/env 注入——改 boundary 规则 8 适用范围，core 消费注入快照。

   **实施勘验修正（2026-12-20，拆 b/c 两子包收官）**：
   - **4-d-5-b（`205435a5`）六处参数化/启动解析**：RuntimeFlags `fromProcess`/`intEnv` env 参数必填（五处 config/plugin 调用点显式传 `KernelEnv.current()`），`resolve` 缺注入兜底由「重读当前 env」改**确定性空表**（全默认口径，进程 env 不再暗改夹具/嵌入方主循环），新增 `toolExposureMode` getter 入 `RuntimeFlagsPort` 契约；`ApprovalSuspendPolicy`/`NativeTokenAccounting` env 兜底上移启动期 configFactory（组合根唯一 env 读取点，策略变纯注入值判定）；`LongHorizonCoordinator.options.env` 必填（Agent 传注入快照）；`ToolResourceGate` 构造缺省改确定性空表（生产装配点 runtime/subagent 工厂显式传）；`ToolExposurePlanner.modeFromEnv` env 必填（agent/stepContextBuilder 切 flags 快照）。
   - **4-d-5-c（`ecd85e8f`）Agent 兜底删除**：构造环境快照缺注入按确定性空表冻结、`withEnvSnapshot` 无宿主直接执行——ADR 预留的「最终批删除」迁移债务清偿，KernelEnv 边归零。语义二选一落地：启动期旋钮走 `RuntimeFlagsPort`，运行期 env 读取/隔离走 `HostEnv`。
   - **boundary 规则 8 表述本身未改**（env 单入口 + ENV 登记名纪律不变）；M3 适用范围收紧随 4-d-7 硬门禁落地。core→config 运行时 import 余 3 处配置校验器（4-d-6 范围）。
4. 4-d-6：node 内置安全类 + 配置校验器端口化——新增窄端口 + 组合根装配。

   **实施勘验修正（2026-12-20）**：

   - **4-d-6-a 配置校验器**：`ResolvedContextPolicy` 真源迁 `contracts/ports/config/resolvedContextPolicy.ts`；
     `ContextPolicyConfigValidator.resolve` / `RetrievalContextConfigValidator.resolve` 只在组合根
     （`Runtime.createRuntime`）执行一次，结果作为 `AttestRuntime.contextPolicy` /
     `.retrievalContextPolicy` 注入；core 只消费解析快照，缺省走 `configPolicyDefaults.ts` 的确定性常量，
     不再 import 任何配置校验器实现。
   - **4-d-6-b node 内置安全类**：按第 3 类定义六个窄端口——`TaintEvaluatorPort`（+`TaintAccumulatorPort`）、
     `CtaAttestationBuilderPort`、`DelegationChainPort`、`ConformalSnapshotIdPort`、`RiskScoringPort`、
     `AutonomyCalibrationPort`；真源全部在 `contracts/ports/security/**` 或
     `contracts/ports/runtime/delegation/**`，实现（`ContextTaintEvaluator`、`CtaAttestationBuilder`、
     `DelegationChainVerifier`、`ConformalSnapshotIds`、`ToolRiskScorerPort`）住 `kernel/security`，
     仅薄委托原静态口径，不复制第二份算法。组合根 `runtime.ts` 与 `subagentRuntimeFactory.ts`
     双点装配；`corePortsAssembler.ts` 装配校准三端口（校准器 + 风险评分 + 污点评估）。
     启用态缺端口按 `NOT_CONFIGURED` fail-closed（CTA 非 off、携带委托令牌、有共形证据三种情形），
     不静默降级为无痕放行。规则 9 要求单文件单类型，故 `CalibrationEffectClass` /
     `ConformalSnapshotInput` / `TaintAccumulatorPort` 各自拆独立契约文件，旧路径保留薄 re-export
     并登记 offpath/WIRING，阶段 5 退役。
5. 4-d-7：上线 archCheck core 具体依赖硬门禁 + 文档同步 + M3 验收复核。

   **前置核查（2026-12-20，4-d-6 收官后）**：`src/kernel/core/**` 对
   config/security/context/receipts/adapters 等实现目录仍有 **49 处 import**
   （runtime 36 / `import type` 13；按域 context 21、security 14、governance 1、skill 3、
   observability 5、supervisor 2、retrieval 2、native 1；config/receipts/adapters 已归零）。
   因此硬门禁**尚不能转阻断**，否则全仓立即红；下一批先按域清理 runtime 36 处与
   `import type` 13 处，再用 `--report` 核对清单无误后转硬门禁。本批不提前上线半截门禁。

   **实施勘验修正（2026-12-20，11 批收官）**：49 处清零，archCheck 硬门禁转阻断。
   - **纯算法/值对象归位**（批 1–4、10–11）：6 个零依赖类（TokenEstimatorCalibrator /
     ContextWindowCatalog / SkillSparsifier / ToolResultBudgetMeter / SupervisorHealthSignal /
     ContextualPrefixBuilder）迁 foundation；安全判据静态类（ToolOutputTrust / ProvenanceTracker /
     EnforcementModeResolver / PromptInjectionGuard / RetrievalPoisoningGate）、token 估算与塑形
     静态类（TokenEstimator / ContextShapers / ContextBreakdownEstimator / ContextPrefixMeter /
     SkillActivationPlanner）、CompactionStateCodec、ContextAssembler、ContextCompactor、
     LongHorizonProtocol 及各自依赖的值对象迁 kernel/util（4-d-3 retrievalSupplyFormat 先例）。
     纯类型 RequestOverhead / NativeToolRunner / CacheMissCause 等迁 contracts 真源，去掉绕道实现的薄 re-export。
   - **有状态/IO 服务端口化**（批 5–9）：CacheHitRateWatch 由组合根按 contextPolicy 门限构造注入
     `cacheHitRateWatch`；SkillRegistry 切既有 SkillRegistryPort；ProjectInstructions 删除 core 现场
     读盘 fallback（缺 loader fail-closed 返回空）；ToolIntentPolicy 判定实现迁 util（零 env 依赖），
     组合根/子代理解析 mode 注入 `intentPolicyMode` 与 `ToolGate.intentPolicy`；PolicySnapshotBuilder
     依赖 node:crypto/JCS 改注入 `policySnapshotBuilder` 端口（缺注入 NOT_CONFIGURED）；
     CalibrationUnitsJournal 注入 `calibrationUnitsJournal`（缺注入走全量快照）。
   - **硬门禁**：`scripts/archCheck.ts` 对 `src/kernel/core/**` 的所有静态 import（含 `import type`）
     目标落在 config/security/context/receipts/adapters/governance/skill/retrieval/native/supervisor/observability
     即红，解析失败按 spec 文本 fail-closed 判定；未解析路径不得借「未解析」逃过门禁。
     实测注入违规 import 时红灯、恢复后绿灯；报告块新增「runtime-core 具体依赖」计数（恒 0）。
   - **M3 判据**：runtime-core 跨模块具体依赖 0（运行时 0 / `import type` 0），
     arch:check 硬门禁阻断，跨层违规 0 / 运行时环 0；行为等价由既有测试与目标测试护航，
     未新增 v8 ignore、未降覆盖、未上调风险阈值。

每批遵守：结构迁移与行为修改分开提交；不靠新增 v8 ignore / 降覆盖 / 上调 drift 过门禁；行为/契约测试经公开端口观察；最后一批统一做 three extension drills 与性能基线复核。

## Consequences

- 正面：M3 从「无法机器判定的口号」变为可判定门禁；避免把 60+ 处一刀切端口化造成的过度抽象与几十文件返工；复用既有 HostEnv/RuntimeFlagsPort/12 个现成端口，不造平行能力；明确 foundation 零 I/O 边界，防止 crypto 类被错误归入。
- 代价：需修改 boundary 规则 8 的适用范围（规范变更，三处文档同步）；部分静态工具类迁 foundation 后需处理 kernel facade 的 offpath 登记与阶段 5 退役；迁移周期跨越多个工作包。
- 风险：第 1 类归 foundation 的依赖链递归验证若遗漏，会引入 foundation→kernel 反向边（archCheck 会红，可在该批拦截）；第 3 类端口化若只移调用点不移状态，可能留下第二个 env 真源——须以「组合根唯一读取点」测试护航。
- 不做的事：不把 foundation 改造成允许 node:crypto 的「准纯」层；不为追数字把值对象拆成空端口；不在门禁未核对清单前转阻断；不因体量预算超支上调阈值放行。
