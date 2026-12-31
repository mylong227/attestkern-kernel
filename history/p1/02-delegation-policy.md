# 第二批 · 子任务隔离、父工作区验收与组织策略

[总表与交接规则](README.md) · [R40](#r40) · [R41](#r41) · [R39](#r39) · [验收](#checks)

**实施记录**　[逐项结果、适用条件与下一批样本](../P1_BATCH2_RESULTS.md)。下文的现状和源码行号保留设计基线。SDK 隔离工作流已改为先交接候选，父级空闲后由可信宿主显式验收。

**本批目标**　一次委派结束时，宿主能回答四个问题。子任务在哪个工作区运行？实际允许什么？父工作区最后验证了哪些内容？哪一版策略支持这些决定？

**建议顺序**　先确定 R39 的策略引用和 R40 的证据字段，再做 R41。普通子代理交回补丁与隔离工作流直接应用补丁是两条路径。两者共享父级验收标准，不能把子代理默认改成自动合并。

## R40

### 按实际执行后端展示子任务的隔离与授权

**场景**　父任务禁止访问网络。子任务使用独立 Git 工作树，但命令后端只支持目录切换。宿主要能拒绝缺少断网证明的操作，并向用户解释具体缺少哪一项能力。

**现状**　[SubagentOrchestrator.run](../../src/kernel/subagent/subagentOrchestrator.ts#L53) 分配并发槽、创建工作区、执行并在清理前提取改动。工作树失败时可进入目录复制模式并禁止写工具。[isolatedPortsFor](../../src/kernel/subagent/subagentOrchestrator.ts#L144) 优先重建沙箱，不能换根时部分路径沿用父端口并告警。[SubagentResult](../../src/contracts/ports/subagent/subagentResult.ts) 已有变更文件、补丁、禁止写、审查和验证字段。应核对的是最终报告和每次实际命令使用的约束是否一致。

### 数据设计

建议在现有子任务结果及父任务保存的摘要中添加可选隔离事实。下表是语义设计，同义字段沿用已有类型。细节只对获授权的宿主公开。

| 要回答的问题 | 事实来源 | 展示与失败规则 |
|---|---|---|
| 在哪里运行 | [工作区创建结果](../../src/kernel/subagent/worktreeOps.ts)、父提交、分配时的父内容版本 | 记录任务 ID、父会话引用、工作区类型和不含本机路径的标识。可信宿主在本地映射真实根。父版本不可观测时标未知，不可直接合并 |
| 可以做什么 | [委派请求](../../src/kernel/subagent/subagentTypes/subagentRequest.ts)、实际工具子集、委派有效期、父策略 | 显示最终允许范围、只读原因与策略引用。不得输出授权令牌。父级拒绝、复制模式禁写和工具自身审批继续生效 |
| 实际限制了什么 | 子根上 [SandboxPort](../../src/contracts/ports/runtime/sandbox/sandboxPort.ts) 返回的 [IsolationEvidence](../../src/contracts/ports/runtime/sandbox/isolationEvidence.ts) | 按[现有四个轴](../../src/contracts/ports/runtime/sandbox/isolationAxis.ts)分别表达限制读取、只写工作区、禁止外连和约束后代进程。每轴保留 `proven / absent / unknown`，不合成为一个“安全”布尔值 |
| 谁支付、还能用多少 | 父预算所有者、子任务额度、实际 usage、未决预占 | 显示预算归属及观测时点。未计量与零消耗分开，不把子上限加回父总额 |
| 改动能否交接 | `attachWrites`、父存储保存结果、补丁字节数和截断状态 | 缺补丁、截断、不可恢复、未持久化要分别可见。禁止把不完整产物当成可合并候选 |

### 实施步骤

1. **从父任务取一次基线。** 创建子任务前记录父版本和委派范围，分配任务身份。区分 Git 提交和含未提交文件的实际内容版本；父树有未提交内容时明确子树实际起点。无法建立可靠关系时允许符合策略的只读分析，禁止自动应用。
2. **从最终端口取证。** 创建工作区并调用 `rescope` 后，对最终注入运行时与命令门禁的同一实例取证。比对规范根、后端、平台、策略版本和有效期。换根失败时不得把父根证据复制给子根。强制轴缺失则阻断受影响操作，普通无需该能力的工具仍按原策略处理。
3. **在使用时重新核对。** 启动时可用不代表运行中一直可用。派发前核对撤权、证据过期、委派预算和命令权限。出现变更记录新的决策引用，保留创建时事实。禁止仅修改前端文案。与 [工具安全切片](../../src/kernel/config/slices/toolSafetySlice.ts) 中已有最低隔离要求共用判定。
4. **交接先于清理。** 在工作树删除前提取补丁与证据，父级持久化可恢复部分后再释放资源。超时、取消、执行异常、提取失败和清理失败各自保留真实结果。清理失败不得掩盖执行失败，也不能泄露绝对路径。旧记录缺字段时显示“未记录”，不从当前机器推断当时能力。
5. **抓住两个出口。** 对比子任务结果、父任务读取的轨迹以及 [隔离工作流](../../src/kernel/autonomy/workflowIsolatedRun.ts#L46) 的沙箱实例。隔离证据的判读共用同一能力边界，工作流与子代理保留各自的生命周期。新增稳定字段先过 API 分层审查。

### R40 验收清单

- [x] **R40-1**　只有工作树时，网络轴不能显示已证明；要求强制断网时命令执行数为零。
- [x] **R40-2**　父证据有效但子根不匹配、证据过期及无法换根三种情况分别拒绝对应操作。
- [x] **R40-3**　复制模式继续禁写，父目录字节不变。
- [x] **R40-4**　两个并发子任务预算不串用，取消其一不影响另一个；关闭后父会话仍能查到各自的证据、补丁可用性和释放结果。模拟后端只能证明门禁逻辑，声称平台隔离有效还需对应平台的后端证据。

## R41

### 合并后的父版本必须单独验收

**场景**　子任务甲把接口默认值改成关闭，乙新增依赖旧默认值的功能。它们改不同文件，各自在原基线上通过，合并后集成测试失败。父任务不得报告可以交付。

**现状与限制**　[WorkflowIsolatedRun.run](../../src/kernel/autonomy/workflowIsolatedRun.ts#L67) 先取得候选路径并执行写入门禁。[WorkflowIsolation.commit](../../src/kernel/autonomy/workflowIsolation.ts#L73) 已比较父版本、应用补丁、可选调用 `verifyIntegration` 并再次读取版本。未提供回调时可能返回 `identical`。现有[回调](../../src/kernel/autonomy/workflowIsolatedRun/workflowIsolatedRunOptions.ts) 返回布尔值，[集成结果](../../src/kernel/autonomy/workflowIsolation/workflowIntegration.ts) 可记录基线和版本。内容相同、回调成功、父任务严格交付分别需要不同证据。

### 顺序与责任划分

1. **收集候选。** 工作流冻结路径与补丁，普通子任务读取实际保存的完整补丁。按任务编号、来源基线、补丁摘要、路径集建立一次集成清单。拒绝路径越界、截断、缺失或源版本不明的自动合并。二进制、删除、重命名的来源和目标都要计入审查范围。
2. **先预测冲突。** 同时比较分配时父版本、现在的父版本和候选起点。区分同一路径被修改、父提交已移动、父树含无关改动、多个候选相互依赖。不能只看 Git 是否可以应用。默认保留父树，返回冲突路径与原因。宿主可选择放弃、在新基线上重新生成或显式审批解决结果，不能静默覆盖。
3. **冻结组合和授权。** 对多个子任务按显式依赖顺序在隔离候选区组装，检查组合后的实际路径与审批范围。复用原写入门禁。审批期间父版本变化则之前的应用计划失效。父树应用与最终检查由同一父级协调入口串行化，外部编辑仍靠内容复核发现。不要把所有会话锁成一条全局队列。
4. **选择验证边界。** 推荐先在候选区筛掉明显失败，再在真实父工作区以应用后版本生成最终验证计划。严格模式没有验证能力或预算时先阻止应用。已有 `verifyIntegration` 可继续服务原内部调用者；若没有可关联的结构化依据，`true` 只能说明回调返回成功。由组合层把父级核验结果传给交付判据，不能在工作流内部构造 SDK 或绕过会话占用检查。
5. **处理活跃会话。** [VerificationPlanRunner.assertIdle](../../src/kernel/composition/verificationPlanRunner.ts#L62) 有空闲约束。工作流作为当前工具执行时，使用现有回合末验证路径，或保存待验收记录并在宿主确认会话空闲后执行。禁止持有会话锁再同步等待同一会话空闲。挂起状态不可显示已交付。
6. **重新建计划。** 输入为父任务要求、全部受影响路径、跨包依赖、父工作区版本和验证环境。对照 R04 的完整计划逐项审批、记账和收集独立报告；父级审查覆盖相同最终版本和路径。未完成、超时、未知写入、环境变化或验证期间再次写入都使原证明失效。子任务成功记录只用于诊断，不能拼成父级通过。
7. **保留失败现场。** 区分“未应用”“已应用待核验”“已应用核验失败”“已确认”。应用后失败时如实标出父树已变，返回受影响路径、补丁和保存位置，阻止发布。[工具结果](../../src/kernel/autonomy/tools/workflow/runWorkflowTool.ts#L235) 与宿主读取要一致。只有用户选择回退且当前内容仍与应用后快照一致，才允许按原路径恢复。发生并发编辑时保留现场，按第三批 R11 预览后处置。

| 验收编号 | 注入条件 | 父工作区、报告、重试要求 |
|---|---|---|
| R41-1 | 两个子任务单独成功，组合后失败 | 父级计划含集成测试，严格交付失败；可定位具体失败项，不能复用子结果 |
| R41-2 | 父路径被用户修改或审批期间 HEAD 推进 | 原授权不能用于新基线，应用前失败不改父树；无关未提交文件始终保留 |
| R41-3 | 回调只返回 true、只返回 identical、缺验证端口 | 在要求完整验证时三者都不能单独放行；无变更路径按既有无需验证语义判断 |
| R41-4 | 应用后验证超时、测试期间再写、保存补丁失败 | 明确是否已应用、是否可恢复；能保留候选时保留，不能恢复时明确报错，不重复应用 |
| R41-5 | 两包正常合并，最终同版全通过，再发送同一集成请求 | 一次应用、一份父计划、逐项费用可核对；重复请求复用可验证结果或显式拒绝 |

**回退**　关闭新的自动集成入口，保留手动取回补丁和只读报告。不可通过回退程序清理尚待处理的工作树、待验收记录或用户文件。

## R39

### 每次决定都能追溯组织策略的来源和版本

**现状**　[ConfigSnapshotComposer.compose](../../src/kernel/composition/configSnapshotComposer.ts#L109) 解析启动策略，[核心 Agent](../../src/kernel/core/agent.ts#L223) 经端口提供有效配置，[PolicySnapshotBuilder](../../src/kernel/governance/policySnapshotBuilder.ts#L28) 对排序后的规则生成 `snapshotHash`。[快照](../../src/contracts/ports/runtime/policySnapshot.ts) 当前为 v1。开启审计时写入 `policy_snapshot`，[AuthorizationLedger](../../src/kernel/receipts/authorizationLedger.ts#L215) 引用快照哈希。规则哈希可解释内容变化，但不足以单独说明组织发布批次和来源。

### 设计与实施步骤

1. **定义组织提供的最小身份。** 仅从受信宿主或已验证的策略加载结果取得不含秘密的策略标识、发布版本、来源类别、有效内容摘要。版本标签不能代替内容一致性。项目文件、工具返回、模型文本无权伪造组织来源。本地部署未启用组织策略时保留原语义并标明本地来源。
2. **先确定配置归属。** 在已有启动组合路径校验值的长度、格式和一致性，禁止在核心读取环境。已配置强制组织策略时，缺来源、同版本不同内容、过期或加载失败应阻止相应启动或派发。不得直接序列化 `envSnapshot`、规则原文、绝对文件路径或令牌。已有安全项继续归原切片，身份字段只由一个启动入口负责。
3. **把身份纳入可验证证据。** 推荐将规范化组织引用作为一条有明确标识的策略规则参与已有快照构建，同时在受审计的快照说明中保存脱敏版本与来源，能重新核对二者。通过 [构建输入端口](../../src/contracts/ports/governance/buildPolicySnapshotInput.ts) 传值，组合根注入。先跑旧格式读取与独立核验；若既有规则集或记录形状不允许扩展，采用独立版本化关联记录，禁止改写 v1 旧字节。同一有效规则不同发布版本要能分辨。
4. **划定生效时点。** 首版按显式启动快照或新运行时切换，不新增后台热更新。新回合开始时带入确定版本，审批、执行、子任务和签证都引用对应快照。普通更新不追改在途历史；紧急撤权应停止后续派发，按新策略重新授权，不能继续使用旧批准。恢复与分叉重新获取当前策略，保留原引用用于解释。
5. **检查遗漏出口。** 沿 [运行清单](../../src/kernel/core/runManifestBuilder.ts)、[执行授权](../../src/kernel/core/loop/stepAuthorizationGate.ts)、[MCP 观察器](../../src/kernel/composition/mcpSessionToolObserver.ts#L69) 和审计导出逐个区分“产生策略决策”和“仅观察”。核对空引用是否可到达真实决策路径；仅观察时明确未参与授权，未经证明不能填入当前策略冒充当时策略。强制审计写入失败时阻断执行。

### R39 验收清单

- [x] **R39-1**　同样配置换字段顺序，规则摘要稳定；换组织发布版本能区分两次决策。
- [x] **R39-2**　同版本内容冲突、缺来源和伪造来源分别阻断，记录不含敏感正文。
- [x] **R39-3**　会话从策略 A 恢复至 B，旧记录可独立复核，旧批准不可错误复用。
- [x] **R39-4**　两个并发运行时分别使用不同策略，子任务与父引用对应，均无全局串用。
- [x] **R39-5**　旧 v1 样本仍能按原算法验证，缺组织信息明确标未知。

**回退**　保留能够读取新记录的审计端。未完成授权与在途任务先核对状态，不能删除组织引用或把受管环境自动降为本地模式。

## CHECKS

### 本批新增回归入口

```powershell
npm.cmd test -- tests/contract/organizationPolicy.test.ts tests/unit/organizationPolicyBinding.test.ts tests/unit/integrationCandidates.test.ts tests/unit/delegatedSandbox.test.ts tests/unit/parentIntegration.test.ts tests/unit/workflowExecutionBoundaries.test.ts tests/unit/workflowIsolationBoundaries.test.ts
```

### 本批已有回归入口

```powershell
npm.cmd test -- tests/unit/subagentIsolationWiring.test.ts tests/unit/subagentOrchestratorFailure.test.ts
npm.cmd test -- tests/unit/workflowIsolationBoundaries.test.ts tests/coverage/wave7/autonomy/workflowIsolatedRun.coverage.test.ts
npm.cmd test -- tests/unit/config/configSnapshotComposer.test.ts tests/unit/config/adapterPolicySnapshot.test.ts tests/unit/authorizationLedger.test.ts tests/contract/configConsumerCheck.test.ts
```

**交给下一批**　以一个父任务、两个子任务、一次策略切换为共同样本，保存脱敏的隔离事实、原始基线引用、组合路径、父级验证和失败后恢复状态。第三批据此检查恢复、分叉和重连是否保留事实但不复用过期权限。
