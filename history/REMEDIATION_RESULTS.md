# AttestKernel 问题修复和验收记录

本次针对 [修复手册](REMEDIATION_PLAN.md) 的 F01 至 F12 与 G01。比较基准为 `develop` 上的 `b402a482`。R01 至 R50 是原始需求索引，其中包含长期度量和宿主能力，本记录只对对应任务卡给出结论。旧手册中的复现数据保留，当前接入方式见 [API](../docs/API.md) 与 [运维指南](../docs/OPERATIONS.md)。

## 修复对照

| 编号 | 现在的行为 | 实现与可复查用例 |
| --- | --- | --- |
| F01 | 未声明的工具、同名扩展、整套替换工具按未知写入处理。可信宿主先限定候选，再独立核对写入前后摘要。漏报、异常、并发改写或中途取消不能被后续普通写入洗掉。 | [变更观测](../src/kernel/adapters/diff/turnDiffHooks.ts) · [SDK 交付](../tests/contract/verifiedDelivery.test.ts) · [观察器边界](../tests/unit/extensionWriteObservation.test.ts) |
| F02 | 写后检查冻结此前已确认的变更和本次目标，收尾按实际最终文件再核对。分步写和多文件补丁适用同一标准。只验证最后一个文件不能交付。 | [工具批次](../src/kernel/core/stepToolExecutor.ts) · [写后验证](../src/kernel/adapters/tool/verify/selfVerifyingToolPort.ts) · [分步与补丁对照](../tests/contract/verifiedDelivery.test.ts) |
| F03 | 预占时分配尝试编号。写后、回合末、额外命令和候选评估只接受原编号。错号不结算，未决记录阻止同一执行者再次派发。内存与持久后端共用判据。 | [验证账本](../src/kernel/adapters/tool/verify/verificationBudget.ts) · [错号与重建](../tests/unit/verificationAttempts.test.ts) · [候选执行](../tests/unit/verificationAccounting.test.ts) |
| F04 | 宿主明确选择后执行多目录计划。逐项审批、扣额度、核对版本、目录、命令、范围及独立报告。v2 拒绝缺项、重复、削减总数和单项冒充整组。一次计划内连续检查，重试先核对上次失败的目录。 | [计划执行](../src/kernel/composition/verificationPlanRunner.ts) · [证据判定](../src/foundation/completionEvidence.ts) · [双包真实 Node 测试](../tests/contract/verificationPlanExecution.test.ts) |
| F05 | 宿主可查询未决预占，并按原执行者、序号、尝试和目标在独占状态下对账。只能记录已核实的非成功终态，不能退款、越过旧失败或补签成功。 | [公开合同](../src/contracts/ports/runtime/completionGate/verificationHost.ts) · [并发对账](../tests/unit/verificationAttempts.test.ts) · [持久化重建](../tests/unit/verificationLifecycle.test.ts) |
| F06 | 公开工作区或 Git 清单范围及不可用原因，限制总量、路径和文件身份。宿主可另外要求环境摘要，未能取得或执行期间变化即拒绝。 | [工作区观测](../src/kernel/adapters/workspace/workspaceRevision.ts) · [清单与恢复边界](../tests/unit/workspaceRevisionBoundaries.test.ts) |
| F07 | 回合内的正奖励必须有绑定成功的路径证据。旧的命令级调用若明确报告了错误路径，同样不记正奖励。新样本标明来源，奖励存储失败不会改变执行事实。 | [过程奖励](../src/contracts/ports/memory/processReward/stepRewardSample.ts) · [正反例](../tests/unit/verificationAccounting.test.ts) |
| F08 | 定义、周期和尝试分别标识。变更定义后不能继承旧成功时间。待重试或待核对的定义拒绝覆盖。相同确认幂等，矛盾确认拒绝。 | [调度器](../src/kernel/automation/routineScheduler.ts) · [身份校验](../src/kernel/automation/routineScheduler/routineClaim.ts) · [重启与竞争](../tests/unit/routineExecutionIdentity.test.ts) |
| F09 | 有空槽才认领。先完成的任务先提交，慢任务不挡其他槽补位。停止、租约丢失和迟到回调保留待核对语义。调度器只在宿主调用 `openRoutines` 后加载。 | [批次执行](../src/kernel/automation/routineScheduler/routineDispatch.ts) · [慢任务与租约](../tests/unit/routineExecutionIdentity.test.ts) · [宿主关闭、重启](../tests/contract/kernelRoutineLifecycle.test.ts) |
| F10 | 锁按会话隔离，只允许仍持有锁的调用链重入。内存和 SQLite 不再用一条队列阻塞无关会话。对外部存储明确重入约定，增加恢复中断和异常释放检查。 | [队列](../src/kernel/adapters/storage/asyncOperationQueue.ts) · [存储合同](../tests/contract/storageReentry.test.ts) · [回滚恢复](../tests/unit/checkpointRecoverySafety.test.ts) |
| F11 | 强制审计核对本轮签证、持久化和各出口状态。关闭有统一期限并复用首次结果。缺证、签证失败、刷新失败及未确认出口不能误报成功。CI 在收口后给出一次最终裁决。 | [内核关闭](../src/kernel/bootstrap/kernelShutdown.ts) · [CI 示例](../examples/ci.mjs) · [CI 验收](../tests/contract/ciHost.test.ts) · [超时和重复关闭](../tests/unit/closeLifecycle.test.ts) |
| F12 | 区分首轮、计划全部轮次、可放行和实际授权。严格命令核对独立批准摘要、任务结果、安全否决和双侧完整性。未知成本不按零计。 | [统计](../scripts/eval/lib/pairedEvaluation.ts) · [CLI](../scripts/eval/longTasksCompare.ts) · [进程级断言](../tests/unit/pairedEvaluation.test.ts) |

## 关键反例与独立验收

- F01、F02 修复前，`npm.cmd test -- tests/contract/verifiedDelivery.test.ts` 退出 1。新加入的 mixed、mixed-report、extension-only、overridden、extension-last、split、split-partial 七种场景均未满足要求。前五种暴露了范围遗漏，后两种用于检验分步写入对完整覆盖与局部覆盖的区分。
- 修复期间，`npm.cmd test -- tests/contract/verifiedDelivery.test.ts tests/contract/verificationPlanExecution.test.ts tests/unit/contractTestImports.test.ts --maxWorkers=2` 退出 0，32 个用例通过。独立观察器能证明两份文件且测试覆盖完整时允许交付。观察器抛错、写后失败、覆盖不足或并发内容不符均拒绝。
- F04 在两个独立包中分别运行 Node 测试并解析独立 TAP 文件。还覆盖了第二包拒绝、额度不足、审批期间文件改变、第二包失败后先复验、伪造计数和降级使用单项结果。审批、进程和报告各自有断言。
- F06 使用构建出的 `dist/index.js` 和真实文件另做 SDK 边界检查，已有文件占 131 字节。总量 33,554,431 和 33,554,432 字节能得到两个不同版本，33,554,433 字节返回 `unavailable / byte-limit`。外置检查脚本 `node workspace-limit.mjs` 退出 0。
- F09、F10 原先包含静态风险判断。新增的调度竞争和存储合同测试只证明所列后端、调用链和故障条件。自定义后端仍须运行同等合同测试。

## 集成与上线注意事项

1. 自定义执行器要回显原始 `attemptId`，新读取方按 `schemaVersion` 区分 v1 和 v2。自定义工具的写集证明由受信后端提供。不要把工具声明、模型回答或合并日志当作独立证明。
2. `kernel.verification.execute` 需要显式启用自验并提供隔离与报告端口。它返回一次新核验结果。历史会话、原结果和已签发证书不被追改。交付时仍需核对完整审查、会话保存及其他阻断项。
3. 环境摘要由宿主决定覆盖哪些依赖、镜像与运行参数，只传非秘密版本摘要。工作区版本本身不保证机器环境相同。
4. 升级调度与存储前停止旧写入进程。未确认外部操作先向原执行器核对，保留原编号和幂等键。关闭超时后不能假定外部副作用已经停止。
5. 配对统计样例仅检查程序是否按规则计算。正式发布使用独立验收方提供的输入摘要和 `--require-left --approved-sha256`，最终看 `releaseAuthorized` 和进程退出码。

## G01 全仓验证

验证环境为 Windows、PowerShell 7.7.0、Node.js 24.22.1、npm 11.19.1、Vitest 5.1.2。Node 与 npm 来自 `C:\nvm4w\nodejs`，项目外缓存承接 TEMP、TMP 和日志。未升级依赖、修改锁文件、降低覆盖阈值或新增覆盖忽略。SQLite 的已登记忽略只移动了索引行号。调度实现由默认不可达变为显式按需加载，两条已无命中的旧豁免随之删除。

2026-12-30 在原项目工作区执行 `npm.cmd run verify`，整链退出码 **0**。本次完整运行使用修复后的源码和测试，未把其他次的定向结果拼入总数。运行结束后只补录本节验收数据。

| 阶段 | 最终结果 |
| --- | --- |
| 类型与静态检查 | 通过。3,296 个受检文件，运行时环、含类型环、核心具体依赖、跨层违规和模块新增违规均为 0。20 项收敛指标在原预算内。 |
| 构建与协议 | 构建通过，13 个显式输出目标、24 个默认资产引用存在。一致性检查通过，75 项检查，原始 113 项，其中确认 39 个预期失败，不能解释为所有协议特性都受支持。 |
| 变异 | 16 项真实变异均被检出，删守卫测试通过。 |
| 主测试 | 1,144 个测试文件通过。8,439 项通过，0 失败，3 项条件跳过。 |
| 覆盖率 | 语句 99.35%（49,663 / 49,987），分支 98.05%（35,253 / 35,953），函数 99.08%（9,361 / 9,447），行 99.59%（45,360 / 45,543）。全局和逐文件门槛均通过。分支和函数余量分别只有 0.05 和 0.08 个百分点。 |
| 压力测试 | `npm run stress` 实际执行，9 个文件、24 项通过。 |
| 公开接口 | `npm run verify:surface` 实际执行至最后的静态副作用检查。13 个入口，594 个按入口统计的符号，2,513 条声明。顶层仍为 60 个符号。 |

三项跳过均沿用项目既有条件。

- [长任务协议](../tests/coverage/core/longHorizonProtocol.coverage.test.ts) 的只读任务目录写入失败用例只在 Linux 执行。
- [读文件合同](../tests/unit/readFileToolContract.test.ts) 的权限拒绝用例在 Windows 跳过。
- [原生内核](../tests/coverage/core/nativeKernel.coverage.test.ts) 的不可用降级场景在本机原生能力可用时跳过。

早期整链曾在旧的不可达清单和未回显尝试编号的测试替身处退出 1。接入调度器后移除了两条已过期的清单记录，测试替身改为回传本次传入的编号，保留原行为断言。最终重跑覆盖了这些用例。npm 提示本机用户配置 `always-auth` 将不再支持，未改用户 registry 或 npm 配置。
