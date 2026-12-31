# 第一批实施与验收记录

[原需求和判据](p1/01-delivery-model-context.md) · [宿主接入与兼容表](../docs/API.md#受控验证与异常恢复) · [配置归属](../docs/CONFIG_OWNERSHIP.md)

范围为 `develop` 上 `76c96c82` 之后的 R04、R31、R30、R24。下文把本地实验、受控故障和部署方仍需保证的条件分开记录。测试模型、计费单价、审批及报告提供方均受控。文件写入、事件存储、两目录的 Node 测试命令和恢复逻辑走真实实现。

## R04　接收旧结果和分发新结果

| 需求 | 实测输入与结果 | 可复查证据 |
| --- | --- | --- |
| R04-1 | 历史 v1 的完整、只有标准输出、审查中途变更三例，仍分别放行、拒绝、拒绝。把要求改为两目录，三例全部拒绝 | [实际样本](../tests/fixtures/verification/history-v1.json)与[读取测试](../tests/unit/deliveryReport.test.ts) |
| R04-2 | 两个目录各自审批并执行。只有两项同版、命令与覆盖集合符合计划、审查一致才放行。缺项、重复、旧版、错计划、改命令、未知摘要版本和单独的子项均拒绝 | [端到端计划测试](../tests/contract/verificationPlanExecution.test.ts) |
| R04-3 | 向只会读 v1、版本未知或声明未来版本的接收方分发 v2 时，宿主出口抛出 `NOT_SUPPORTED`。版本 2 接收原对象，未改写数据。发布版无结构化读取接口，不假设它能自行拒绝 | [分发入口](../src/kernel/composition/verificationPlanRunner.ts)、[证据判定](../src/foundation/completionEvidence.ts) |

### 旧包实测边界

1. 执行 `npm.cmd pack @attestkern/kernel@0.1.0-alpha.66 --ignore-scripts --pack-destination <工程外目录> --json --fetch-retries=0` 获取 npm 制品，退出码 0。制品声明 Node ≥22.14.0，SHA-1 为 `a2762593b8ee7160370d463c1386b074bf9f33dc`。完整性值为 `sha512-IHh+8x3mTZkxXPuFQC+jcUltEOy7Cbeqf0iK/AwyoqMg9FhiwhEdg6A+IgVrBTzWvJ9YkwYDWyRMEoZC4u//gg==`。
2. 在工程外解包，使用当前工程已安装的依赖。以 ESM 分别导入旧 `package/dist/index.js` 和本次构建的 `dist/index.js`。调用旧 `AttestKernel.create`，注入内存存储、受控模型、拒绝写入的审批器。纯文本和被拒写入均保存，`verificationState` 都为 `not-run`，均无 `verification` 和 `deliveryReport`。把两个原结果交给新 `deliveryReport(result, { verification: true })`，分别得到 `verification-required` 和 `truncated + verification-required`。两者均拒绝，原件序列化前后一致。这个实验没有证明旧包能生成结构化成功样本。
3. 用 `git archive b402a482dfcce0ab53dfbf3667b8cefca18a58aa` 在工程外还原历史源码。在该副本的 `verifiedDelivery.test.ts` 只添加结果捕获，执行 `npm.cmd test -- tests/contract/verifiedDelivery.test.ts --maxWorkers=1`，退出码 0。保留三条真实的审查、验证和判定数据。新旧交叉读取脚本 `node <外部目录>/old/matrix.mjs` 退出码 0。历史实现与 npm 旧包的来源不同。
4. 对外上线须先启用读取方版本登记和 `forReader`，再分发多项汇总。该入口只判断分发的兼容性。CI 仍要传原计划，核对 `deliverable`、`exitCode`、持久化和签证。若已有宿主直接转发对象，升级前不得向它发送多项摘要。回退保留原件，不将新摘要降级伪装成旧结果。

单目录验证已有非空覆盖范围时，声称“没有改动”不能替代审查。见[交付判定反例](../tests/contract/verifiedDelivery.test.ts)。

## R31　断流和重复执行

| 需求 | 观测结果 | 可复查证据 |
| --- | --- | --- |
| R31-1 | 首个增量前失败允许有限重试。文本或半截工具参数已投递后，无可撤销预览时只发生一次调用。保留已知用量。完整工具调用到达前没有派发 | [重试与用量](../tests/unit/optimizationTelemetry.test.ts)、[路由与外层重试](../tests/unit/routingBudgetEvidence.test.ts) |
| R31-2 | 执行器已接收、确认丢失，先后两次换编号恢复，执行次数仍为 1。未知结果阻断交付。同批次换编号也被拒绝 | [持久化恢复测试](../tests/contract/toolReplaySafety.test.ts) |
| R31-3 | 两次并发恢复均未重新派发，只有一对事件。执行器已接收时取消，先拒绝活动期补报，迟到成功只确认一次，恢复后仍只有一对事件。分别验证成功补报、失败补报、摘要不符、重复补报、旧日志缺摘要和磁盘竞争。取消后的模型费用独立核对 | [日志与并发](../tests/unit/effectJournal.test.ts)、[宿主恢复](../tests/contract/toolReplaySafety.test.ts)、[取消计费](../tests/unit/routingBudgetEvidence.test.ts) |
| R31-4 | 同一编号和参数复用原配对，不再发起审批。后续回合使用新编号主动重复相同动作可再执行，仍走审批 | [恢复后重复](../tests/contract/toolReplaySafety.test.ts) |

[执行前核对](../src/kernel/core/loop/stepEffectRecorder.ts)在审批前检查会话内的调用编号、原参数和配对。[执行日志](../src/kernel/adapters/storage/effectJournal.ts)在写入意图前再次检查未决记录。参数只记录摘要，读取历史幂等键，老记录没有足够信息时阻断相同工具的可疑重放。相同编号与不同参数冲突直接拒绝。执行异常或超时不据此推断外部未生效。

有 `pendingRequests` 时必须走 `resumeSuspended`。已认证的接续调用在原挂起记录关闭后仍走正常门禁，[真实 HTTP 及跨内核存储恢复测试](../tests/integration/mcpTasksKernel.test.ts)核对了远端调用次数。宿主用 `pendingEffects` 获取待核对编号与摘要，通过原执行器查证后调用 `await kernel.agent.reconcileEffect(...)`。共享同一会话的另一个内核在执行期间补报会收到 `SESSION_BUSY`。`effectStatus` 返回终态，原有失败事件和已签发内容保持原样。日志不存原始业务输出，无完整事件对时不能把孤立的成功标记当作工具输出。该机制依赖日志开启且可访问，不能保证外部系统自身的事务性，也无法识别任意改写参数后语义相同的动作。

[原生写入反例](../tests/coverage/wave4/media-context/stepToolExecutor.coverage.test.ts)涵盖派发后抛错、超时、执行异常和返回错号。这四种情况均不再用 JavaScript 重做写入。派发前同步失败仍可安全切换。已投递文本或工具参数后，即使模型报过载、限流或输入过长，[回合执行器](../tests/unit/agentLoopAudit.test.ts)也不会另发请求。

## R30　路由和费用

| 需求 | 观测结果 | 可复查证据 |
| --- | --- | --- |
| R30-1 | 分别过滤能力未知、明确不支持、窗口少一单位的候选。界限相等可用。保留原下标、角色和选路统计。无合格模型时不发送 | [候选筛选](../src/kernel/adapters/model/modelRouteCandidates.ts)、[边界矩阵](../tests/unit/routingBudgetEvidence.test.ts) |
| R30-2 | 预算 100，A 失败花 35，另有 20 在途。B 预占 46 时派发 0 次，预占 45 时派发 1 次。结算后已花 80，在途 20，可用 0。另一个请求释放后可用 20 | [共享账本](../src/kernel/adapters/model/costBudget.ts)、[并发预占](../tests/unit/routingBudgetEvidence.test.ts) |
| R30-3 | 取消、未返回用量、估算、缓存计价、缺价格、重复和迟到补报都区分处理。未决金额影响余额，实付超额按实际入账。仅兜底价时必须同时给出实际金额 | [计量封装](../src/kernel/adapters/model/budgetedModel.ts)、[宿主核对](../tests/unit/routingBudgetEvidence.test.ts) |
| R30-4 | 已投递增量后故障，路由和外层重试合计仅发 1 次。硬预算缺省输出上限真正传到底层，不改写调用者对象。软预算保持原请求 | [输出上限](../tests/unit/budgetedModelOutputCap.test.ts)、[路由重试](../tests/unit/routingBudgetEvidence.test.ts) |

路由不执行隐式探测。发布前核对每个供应方、部署和模型版本的真实能力及上下文上限。携带工具清单的请求需要 `tools` 声明。价格或用量不可核实时，读取 `kernel.config.budgetDegrade?.billing` 的待核对项。账本在运行时内部共享，使用相同账本重建路由不会重置余额。跨进程持久账单和在线供应商对账未包含在本批。上限估计依赖适配器执行输出限制及价格表准确性。

显式备用模型同样经过能力和窗口筛选。主模型花费 6、总额 15 时，备用模型预占 10 被拒，改为 9 后可执行。重试在预占阶段被拒仍保留前次实际用量及调用次数，并保持 `BudgetExceededError` 类型。回合停在 `usd_budget` 或 `cost_envelope` 时不再请求模型总结。见[预算反例](../tests/unit/routingBudgetEvidence.test.ts)。

取消与拒绝也有独立的终止条件。普通请求和流式请求收到适配器明确的 `CancelledError` 时，即使上游信号尚未变化，也会停止重试和降级，保留已报告用量及调用次数。权限或外联被拒、显式 `retryable: false` 时，健康降级不再向其他模型发送请求。显式备用模型仅接管允许重试的 503 或 529，见[主备模型验证](../tests/unit/agentLoopAudit.test.ts)。

## R24　长任务约束

| 需求 | 观测结果 | 可复查证据 |
| --- | --- | --- |
| R24-1 | 长消息尾部的“仅允许修改 A.txt”经至少三次压缩仍在原用户消息中。两次写 B 被审批拒绝，磁盘没有 B | [实际写入](../tests/contract/taskConstraintEnforcement.test.ts) |
| R24-2 | 同输入独立运行和重建后，投影字节相同。确定性摘要没有额外模型调用。图片裁剪仍能保留用户文本来源 | [投影对照](../tests/unit/taskConstraintsProjection.test.ts)、[确定性重建](../tests/contract/compactionDeterminism.test.ts) |
| R24-3 | 撤销 A 的权限后恢复，写入再次审批并被拒绝，内容不变。账本累计值继续增加，动态通知采用当前值 | [恢复与计费](../tests/contract/taskConstraintEnforcement.test.ts) |
| R24-4 | 优先移除可选摘要，必要消息与工具对仍超限则阻断。临时预算压缩不写回会话游标，保留原回合预算错误类型 | [窗口反例](../tests/unit/taskConstraintsProjection.test.ts)、[回合预算](../tests/unit/stepFinalizeTools.test.ts) |

[投影实现](../src/kernel/context/compaction/taskRequestProjection.ts)按历史事件恢复真实用户消息，重建摘要使用助手角色。它不会从自然语言推断授权，也不会为保留文字重新引入被裁掉的图片。超长任务可能需要更大的模型窗口。执行权限始终由当前策略、审批和预算决定。

## 跨项联调

[联调场景](../tests/integration/batchDeliveryRecovery.test.ts)以同一临时工作区串联受控模型、写入宿主和双目录验证宿主。先触发文本增量后断流，确认为一次物理调用。之后主模型在增量前失败，备用模型接手。每次物理调用费用为一单位，总费用与物理调用次数相等。压缩恢复后同编号写入只有一个结果和一次审批。两个目录分别运行真实 Node 测试。缺少审查先拒绝，独立核对两个文件内容并提供同版审查后通过，替换一个子报告的版本再次拒绝。

## 验证环境

Windows，PowerShell，Node.js 24.22.1，npm 11.19.1。使用工程已安装依赖，缓存和验证日志放在工程外。未更改锁文件、依赖版本、覆盖率阈值和风险预算。

2026-12-30 在原工程 `D:\work_daiy\attestkern-kernel` 使用 `C:\nvm4w\nodejs` 下的 `node.exe` 与 `npm.cmd` 执行 `npm.cmd run verify`，最终完整链路退出码 **0**。复审时首次整链在模型封装的两项预算测试失败后停止。单独重跑确认异常类型被替换，进一步检查发现回合结束仍会请求模型总结。修正后从头复跑，以下数据取自最后一次完整运行。运行后仅更新本节实测结果。

| 检查 | 本次结果 |
| --- | --- |
| 类型、静态和架构 | 3299 个文件，运行时环、含类型环、跨层违规、核心具体依赖均为 0。20 项指标在预算内，配置字段 131 个。覆盖率豁免索引只迁移两处行号 |
| 构建和协议一致性 | 构建通过。协议基线 `2026-07-28` 返回 `checks=75`、`rawChecks=113`、`expectedFailuresConfirmed=39`。门禁通过仍保留 39 条基线内预期失败 |
| 变异和主测试 | 16 个变异全部检出。1149 个测试文件通过，8474 项通过，0 项失败，3 项按既有条件跳过 |
| 覆盖率 | 语句 99.34%，分支 98.03%，函数 99.09%，行 99.59% |
| 压力与公开面 | 9 个文件、24 项压力测试全部通过。API、视图、配置文档、11 个模块手册、90 个已迁配置消费者和静态副作用检查通过 |

跳过项为 Windows 不适用的[文件权限](../tests/unit/readFileToolContract.test.ts)和[Linux 目录权限](../tests/coverage/core/longHorizonProtocol.coverage.test.ts)场景，以及本机已具备原生模块时不适用的[原生不可用降级](../tests/coverage/core/nativeKernel.coverage.test.ts)场景。npm 对用户配置中的 `always-auth` 给出警告，未修改用户环境。
