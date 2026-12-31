# AttestKernel 内核逐项修复与验收手册

**当前进度**　F01 至 F12 与 G01 的最终结果见[第一阶段验收记录](REMEDIATION_RESULTS.md)。后续 12 项 P1 按[第二阶段四批需求与详细设计](p1/README.md)逐项核对。R04、R31、R30、R24 见[第一批实施与验收记录](P1_BATCH1_RESULTS.md)。R39、R40、R41 见[第二批实施与验收记录](P1_BATCH2_RESULTS.md)。R11、R16、R19 见[第三批实施与验收记录](P1_BATCH3_RESULTS.md)。R44、R45 见[第四批实施与验收记录](P1_BATCH4_RESULTS.md)。本文保留修复前的证据和当时的建议。

**修复前判断**　建议先处理 F01，再验证 F02 保持正常可交付。当时原工程完整验证 G01 尚未通过。在 F01 的反例消除前，带可写扩展的自动任务需要额外核对实际文件差异，不能只凭严格交付标记合并。

基线为 2026-12-30 的 `develop`，版本 `0.1.0-alpha.66`，提交 [b402a482](https://github.com/mylong227/attestkern-kernel/tree/b402a482dfcce0ab53dfbf3667b8cefca18a58aa)，源码树 `c9026dd61938d00c86556568949070fc2bd11962`。此为开发前的证据与计划，未声称以下项目已修复。

[修复索引](#queue) · [开发批次](#order) · [关键合同](#design) · [逐项任务](#tickets) · [50 项需求追踪](#trace) · [逐项验收与交接](#handoff) · [发布检查](#release)

## QUEUE

### 如何判读这份清单

- **F01 至 F12** 是需要逐项处置的发现，含 2 项公开 SDK 反例、6 项内部实验或能力边界、3 项静态条件风险、1 项评测口径问题。**G01** 单独跟踪工程发布门禁。它们的证据强度不同，不能把 13 项全部称为已确认的线上故障。
- **R01 至 R50** 沿用既有需求编号。它们是验收范围，其中也有保留项和待度量项。一个 F 可关联多个 R，一个 R 也可能依赖多项 F。两张清单分别统计，不合计成缺陷数。
- **执行方法**。选取下表中的一个编号打开任务卡。先把反例或待核条件写成可观察的测试，记录原结果，再按小步骤修改。用相同输入验证修复与反例，独立复核后把命令、退出码和证据填入交接记录。
- **关闭条件**。复现类问题需要修复前后的对照。静态推测先验证，反证充分可按“已排除”处理。产品能力尚未启用时可登记“暂缓”，写明范围和重启条件。不得把“未触发”“没有时间测”“不适用”记为用例通过。
- **定位规则**。源码链接固定在审查提交，任务卡还给出仓库内相对路径。后续代码移动时通过方法名、用例名和调用链重新定位。已有测试路径是补测入口，并不表示当前已具备所有验收断言。

### 修复索引

| 编号 | 优先级 | 处置对象 | 当前依据 | 建议责任模块 |
| --- | --- | --- | --- | --- |
| [F01](#f01) | P0 | 可写扩展漏审，严格交付错误放行 | 公开 SDK 已复现 | tools、runtime-core、组合根 |
| [F02](#f02) | P1 | 分次写入与单次补丁按同一最终范围验证 | 公开 SDK 已复现 | runtime-core、tools、组合根 |
| [F03](#f03) | P1 | 验证结果绑定原始执行尝试 | 内部替换执行器已复现 | tools、验证预算 |
| [F04](#f04) | P1 | 支持有授权的多目录验证和逐项汇总 | 能力缺口，现有拒绝合理 | tools、contracts、宿主 |
| [F05](#f05) | P1 | 补齐中断后未决验证的查询与对账 | 内部已复现阻塞，恢复能力待补 | tools、persistence、宿主 |
| [F06](#f06) | P1 | 说明工作区快照证明范围与不可用原因 | 内部已复现边界 | 工作区适配器、policy-safety、宿主 |
| [F07](#f07) | P2 | 区分测试命令成功和任务修复成功 | 内部已复现，指标含义待定 | tools、过程记忆 |
| [F08](#f08) | P1 | 后台任务定义更新不能继承旧执行成功 | 内部调度器已复现三例 | extensions-autonomy、调度存储 |
| [F09](#f09) | P2 | 隔离慢任务，逐项提交并有界关闭 | 静态风险，先验证 | extensions-autonomy、任务生命周期 |
| [F10](#f10) | P1 条件性 | 明确替换存储的会话锁及回滚合同 | 静态风险，未复现内置死锁 | persistence、存储端口 |
| [F11](#f11) | P1 条件性 | 强制审计宿主需要明确的关闭与留证结果 | 静态风险，依赖宿主策略 | bootstrap、audit-receipts、CI 宿主 |
| [F12](#f12) | P1 评测 | 分开首轮配对统计、全轮完整性与放行结论 | 源码可推导，待 CLI 对照 | evaluation-ops、评测脚本 |
| [G01](#g01) | 发布阻塞 | 恢复仓库完整验证并保留原质量阈值 | 相同源码树整链退出 1 | 各修改模块、发布维护者 |

## ORDER

### 推荐批次与并行关系

| 批次 | 工单 | 可以开工的条件 | 完成本批必须拿到的证据 |
| --- | --- | --- | --- |
| 0 基线 | G01 定位，F01、F02 建反例 | 同一源码版本与工具链 | 复现输入、两种写入最终文件、SDK 报告、原始门禁日志 |
| 1 避免误放 | F01 | 可独立实施 | 扩展混写不再漏审，已知无变化与完整写入仍可正常处理 |
| 2 执行身份 | F03 → F05 | 可与 F01 并行 | 错号不能结算成功，旧尝试可通过可信方式核对，次数不会重置 |
| 3 最终快照 | F02 → F07 | F01、F03 的接口稳定，F05 预算规则明确 | 同一最终目标用两种写法均能验收，范围不完整仍拒绝，过程指标不混用 |
| 4 输入与多包 | F06 → F04 | F06 可提前验证；F04 等待 F02、F03、F05、F06 | 环境范围可说明，两个独立检查有两笔授权和可追踪的结果 |
| 5 后台调度 | F08 → F09 | 独立于公开 SDK，可并行推进 | 三个身份竞态均有保护。只有慢任务问题得到证实才变更领取策略 |
| 6 替换边界 | F10、F11 | 可独立验证，先明确替代存储和宿主使用场景 | 锁合同、审计策略的正反例或可排除问题的证据 |
| 7 评测和发布 | F12、G01 终验 | F12 可提前核验。G01 以本次拟发布的最终树为准 | 统计与放行语义分开，整链原始命令退出 0，行为反例通过 |

**依赖不是要求一次改完所有模块。** 最小止损可以先独立交付 F01 对未知影响的拒绝。G01 是正式发布检查。未启用的能力、静态风险和后续度量分别跟踪，由维护者根据实际承诺决定是否进入同一版本。

### 建议第一项改动

1. 以 [verifiedDelivery.test.ts](../tests/contract/verifiedDelivery.test.ts) 第 32 行附近的真实 SDK 夹具为起点，保留已有的 pair 和 pair-confirmed 补丁用例，增加混合写入和返回 writtenPaths 两种模式。沿用临时工作区、可控模型、审批、独立 TAP 与审查观察，临时文件放在工程外。
2. 分别记录扩展文件是否真实存在、审查输入包含的文件名、报告器声明路径、review.state、review.coverage、verification.state、reasons 以及两种交付策略的布尔值。先观察旧版本错误放行，再以正确结果写断言。
3. 修改工作区影响的入口判定。无可验证约束的扩展应在执行前让本轮覆盖范围失效。不要先改最终报告去过滤特定工具名，也不要创建新的平行风险名单。
4. 检查两个方向。加入未知影响后，后续已知写入不能冲掉未知状态。纯只读问答、正常内置写入仍正常。F02 负例不能因为这一改动被绕过。
5. 本项先独立完成 CR。受约束扩展如何重新获得完整覆盖可随后单独实施。若仅完成拒绝路径，在记录里写“已止损，正向能力待补”，不要直接关闭全部 F01。

## DESIGN

### 关键代码合同与数据流

下列为拟议责任分配和逻辑，不是现成 API。实施时先复用已有端口和结构，只有跨模块与对外稳定数据才需要契约变动。

```text
工具安装 → 解析本次调用的影响 → 读取候选路径基线 → 执行 → 读回并核对
                                                        ↓
                     按回合冻结唯一变更快照，记录代次、版本、补丁与范围
                      ├─ 未知或仍有在途写入 → 明确不完整，不能当成无改动
                      ├─ 证实无变化 → 按真实任务的审查与验证要求判定
                      └─ 已知变化
                          ├─ 审查完整补丁 → 审查结论及阻塞项
                          └─ 获批检查计划 → 预占 → 逐项执行 → 核对身份与版本 → 结算
                                   ↓
              同一最终版本 + 覆盖全部必跑项 + 满足审查和宿主策略 → 交付报告
```

| 现有责任点 | 应掌握的信息 | 发生冲突时的行为 |
| --- | --- | --- |
| ExtraTool、内置工具安装器与 TurnDiffHooks | 影响是否可证明、候选路径、前后实际内容及来源 | 未知、缺基线、漏报或执行中断时使本轮证据失效 |
| TurnDiffTracker | 同一回合一份基线、变更代次、失效原因、待处理写入 | 不将旧版本证明重新绑定到新写入；新回合清理，其他会话隔离 |
| AgentStepAssembler 和 TurnReview | 同一份已冻结快照、审查补丁与检查计划 | 版本或范围变动时重新计划。预算不足保留缺口 |
| VerificationBudget 和 TestEvidenceVerdict | 授权目标、owner、actor、run、attemptId、命令、目录、路径摘要、版本 | 先比较真实结果与原预占，再结算。拒绝不同尝试拼接或事后补写身份 |
| CompletionEvidence 和 DeliveryReport | 已确认的检查、审查范围、最终版本、任务要求 | 缺项产生可定位的原因。严格模式不能把未知当成成功 |
| RoutineScheduler 和 RoutineStore | 作用域、定义版本、触发周期、尝试身份、租约、持久结果 | 旧执行只写旧历史。同周期可重试，不能跨定义继承成功 |
| CI 宿主和审计出口 | 任务状态、持久化、签证和必要留存的最终结果 | 强制项未确认时不发布成功。可选策略另行记录状态 |

### 最容易误修的五处

| 情形 | 看起来能解决问题的改动 | 正确处理 |
| --- | --- | --- |
| 扩展工具声称只写一份文件 | 直接信任 writtenPaths | 可信写入约束或独立观察是完整性依据，工具返回值只参与核对 |
| 分步写入被误拦 | 路径有交集或报告是超集就通过 | 执行前冻结正确的完整范围，并对同一版本逐项匹配 |
| 重启后仍有占用 | 清空 pending 或按超时退还次数 | 先确认原操作是否已派发与执行，再依据原身份追加结论 |
| 定义更新 | 只换幂等键或重置计数 | 同时处理版本、周期、尝试、旧历史和未决执行归属 |
| 指标未达 | 追加忽略、替换阈值或只执行成功子命令 | 用有意义的行为测试覆盖缺失分支，跑原工程完整命令 |

### 公开入口的最小回归矩阵

两种交付要求分别为仅审查，以及同时要求审查和验证。下表“严格”指后者。受控宿主显式批准固定命令，使用临时工作区和真实 Node TAP 结果。路径由已知测试读取目标显式声明，未使用覆盖率仪器计算。模型与审查意见受控，未测真实外部模型或生产沙箱。

| 情景 | 审查基线观测 | 应达到的结果 | 对应 |
| --- | --- | --- | --- |
| normal，正常写入且回答有文件行号 | 审查和测试都包含 answer，严格通过 | 继续通过 | F01 |
| extension，未知扩展单独写 index | 未发起审查，仅审查要求通过，严格已因缺验证拒绝 | 仅审查同样不得声称无须审查 | F01 |
| mixed，扩展写 index 再内置写 answer | index 实际存在，审查与测试只覆盖 answer，严格却通过 | 明确拒绝，完整范围得到证明后才可放行 | F01 |
| mixedReport，扩展同时声明 writtenPaths | 仍漏审并放行 | 只靠自报不得通过 | F01 |
| twoWrites，内置写两份但仅测 answer | 两份均送审，严格已拒绝 | 必须继续拒绝 | F01、F02 |
| 不给最终文件行号 | normal 和 mixed 均拒绝 | 仅作控制组，不能用它证明漏审已修 | F01 |
| jointBothPass，连续两次写 | 两次测试均读两份文件并通过，审查完整，严格仍拒绝 | 最终版本的完整证据足够时通过 | F02 |
| jointBothPass，一次补丁 | 目标内容相同，严格通过 | 继续通过 | F02 |
| joint，首轮失败随后修正 | 最终仍有 gate-failed | 必须取得覆盖原失败目标的新证明才解除，不能仅凭后一次命令退出零清除 | F02、F05 |

## TICKETS

### 工作卡的使用方法

每张卡含可复核事实、定位、最小步骤、验收编号、定向命令和回退范围。卡片中的命令是开发时建议执行的仓库原生命令，工作目录为项目根。**本次编写文档没有执行这些待开发用例。** 先把缺少的断言加进相应测试，再跑命令。若新增测试文件，必须把新路径加入定向命令。命令成功并不自动完成所有检查项。

### F01

**可写扩展漏审，严格交付错误放行**　·　P0　·　公开 SDK 已复现

建议责任模块为 tools、runtime-core、组合根。可直接开始。关联需求 R07、R09、R13、R14、R20、R49。

**复现与限制**　在空临时工作区批准扩展 export_index 写 index.cjs，随后内置 write_file 写 answer.cjs。最终回答引用 answer.cjs:1，审查返回零发现，真实 Node 测试只检查 answer。mixed 和 mixedReport 的 index 都已存在，审查输入都不含它，严格交付却为 true。后者明确返回了 writtenPaths。单独跑扩展时仅要求审查也能通过。

**原因与核对重点**　未列入内置写入与变更集合的扩展会得到空目标，post 直接返回。审查与计划随后读取同一份不完整集合。单纯改最终报告或信任工具自行上报的路径，无法证明写前状态，也找不到漏报的文件。被授权执行不等于其副作用可核验。

**优先定位**

- [`src/contracts/ports/tool/extraTool.ts:5-10`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/contracts/ports/tool/extraTool.ts#L5-L10)
- [`src/kernel/composition/tools/builtinTools.ts:70-73`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/composition/tools/builtinTools.ts#L70-L73)
- [`src/kernel/adapters/diff/turnDiffHooks.ts:66-104`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/diff/turnDiffHooks.ts#L66-L104)
- [`src/kernel/adapters/diff/turnDiffHooks.ts:167-186`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/diff/turnDiffHooks.ts#L167-L186)
- [`src/kernel/core/turnDiffTracker.ts:137-169`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/core/turnDiffTracker.ts#L137-L169)
- [`src/kernel/core/loop/turnReview.ts:47-80`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/core/loop/turnReview.ts#L47-L80)
- [`src/kernel/composition/agentStepAssembler.ts:363-383`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/composition/agentStepAssembler.ts#L363-L383)
- [`src/foundation/workflowCompletion.ts:53-66`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/foundation/workflowCompletion.ts#L53-L66)

**实施步骤**

1. 先在 SDK 合同用例中建立独立的文件观察器，对比临时工作区的真实前后内容。补扩展先写、内置先写和扩展单独写三条路径。让模型输出合法行号，排除无引用造成的另一层拒绝。
2. 在组合层把工具贡献与工作区影响解析关联。扩展未受可信约束时，调用前标记本轮差异未知，保存首个原因。仍允许按现有策略调用。禁止把未知分类改成空目标。
3. 复用已有 MutationTargets、路径根检查、writeEvidence 和 WriteOwnership。候选路径先读基线后核对实际结果。扩展若能绕过受限写端口，必须有可信隔离区前后对比，否则保持未知。
4. 将未知状态传播到审查与验证计划。后续正常写入不得恢复为完整。要求完整审查或严格验收时返回明确拒绝原因。合法纯查询、文件审批和网络策略保持原语义。

**逐项验收**

- [ ] **F01-1**　mixed 与 mixedReport 均能看到实际写入，证据未补齐时严格交付为 false，原因定位到范围未知或未覆盖；不得仅因缺失文件行号而失败。
- [ ] **F01-2**　扩展单独写入且影响未知时，仅要求审查也拒绝。只读问答与普通单文件正例仍可通过。
- [ ] **F01-3**　可核验的扩展与内置写入覆盖两个文件，审批、审查输入、测试范围及最终工作区一致时可通过。
- [ ] **F01-4**　扩展多写、少报、写后抛错、取消、同文件被用户并发修改及未知后再正常写均不能恢复完整，下一回合与其他会话无污染。

**现有回归入口**

```powershell
npm.cmd test -- tests/contract/verifiedDelivery.test.ts tests/unit/turnVerificationEvidence.test.ts tests/unit/turnDiffReset.test.ts tests/unit/deliveryReport.test.ts tests/contract/verificationReporter.test.ts tests/contract/ciHost.test.ts
```

**回退与保护**　先单独提交未知影响拒绝，再接受受约束扩展。若第二步需回退，保留第一步和拒绝原因，改用人工核对，禁止重放已执行的写操作。

[返回索引](#queue) · [查看关联需求](#trace) · [填写交接](#handoff)

### F03

**验证结果绑定原始执行尝试**　·　P1　·　内部替换执行器已复现

建议责任模块为 tools、验证预算。可与 F01 并行。关联需求 R07、R08、R38。

**复现与限制**　先在 MemoryStorage 预占一次。受控 runner 收到预占编号，结果却返回另一个合法编号 report-1，其余字段满足计划。wrongAttempt 观察到 attemptMismatch=true、state=passed、verifiedOnly=true、exitCode=0。内置 ShellTestCommandRunner 正常透传编号。

**原因与核对重点**　预算账本核对 run 和 actor，写回 reservation 的身份。摘要只检查格式及存在性。接收结果时缺失与本次实际派发身份的相等性检查。该实验不能推出默认 SDK 执行器会混用结果。

**优先定位**

- [`src/kernel/adapters/tool/verify/turnEndCompletionGate.ts:60-88`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/tool/verify/turnEndCompletionGate.ts#L60-L88)
- [`src/kernel/adapters/tool/verify/selfVerifyingToolPort.ts:406-432`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/tool/verify/selfVerifyingToolPort.ts#L406-L432)
- [`src/kernel/adapters/tool/verify/verificationBudget.ts:117-135`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/tool/verify/verificationBudget.ts#L117-L135)
- [`src/kernel/adapters/tool/verify/verificationBudget.ts:169-192`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/tool/verify/verificationBudget.ts#L169-L192)
- [`src/kernel/adapters/tool/verify/shellTestCommandRunner.ts:62-72`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/tool/verify/shellTestCommandRunner.ts#L62-L72)
- [`src/foundation/completionEvidence.ts:35-41`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/foundation/completionEvidence.ts#L35-L41)

**实施步骤**

1. 在写后、收尾和额外检查三条路径注入返回错误编号的 runner。记录预算申请、runner 实收编号、结果编号与公开摘要，确认错误发生在绑定阶段。
2. 由共享验证责任点比较预占值与报告原值。凡对外声称通过的结果必须有相同的非空编号。主会话、子会话、回合、命令、目录与计划由可信调用上下文关联，不得用预期值回填不匹配的报告。
3. 持久化时在同一独占锁内再次核对原记录，拒绝错配并保存异常来源。无存储时也核对本次分配的身份。区分明确的内部中断收尾与 runner 返回的成功，不得要求中断凭空产生成功报告。
4. 拒绝路径保持旧失败，不能写入正奖励或把未确认任务变成已知成功。接入 F05 的恢复机制。

**逐项验收**

- [ ] **F03-1**　合法编号能通过。错误、缺失、迟到及跨 actor 的编号均不能变成 passed，交付退出非零。
- [ ] **F03-2**　同一结果重复回调至多产生一个终态，冲突回调保留原账本并显式拒绝。
- [ ] **F03-3**　有存储与无存储两条路径一致。内部中断能记录非成功终态，不能覆盖真实旧失败。

**现有回归入口**

```powershell
npm.cmd test -- tests/unit/verificationLifecycle.test.ts tests/unit/verificationEvidenceVerdict.test.ts tests/unit/turnVerificationEvidence.test.ts tests/contract/verificationReporter.test.ts
```

**回退与保护**　若第三方执行器未传编号，明确报告不满足证据合同。保留命令输出用于诊断，禁止用缺号兼容逻辑恢复成功。

[返回索引](#queue) · [查看关联需求](#trace) · [填写交接](#handoff)

### F05

**补齐中断后未决验证的查询与对账**　·　P1　·　内部已复现阻塞，恢复能力待补

建议责任模块为 tools、persistence、宿主。依赖 F03 的身份规则。关联需求 R08、R16、R32、R38、R49。

**复现与限制**　预算对象一申请后未正常结算，在同一 MemoryStorage 上新建对象二，观察到 pending-verification 及 budget-unavailable。另一次失败后换命令仍被拒绝，原命令可再申请。现有 verificationLifecycle.test.ts 第 34–58 行还覆盖 JsonlStorage 重建后，由持有原 run 的内部调用者执行 settle。

**原因与核对重点**　阻止同一执行者重发是已有保护。需要补齐的是宿主能否找到原始尝试、查到可信执行状态、据此对账。当前证据不能证明预算永久锁死。先清点调用入口，若已有安全恢复功能，优先补齐可达性、说明和合同用例。

**优先定位**

- [`src/kernel/adapters/tool/verify/verificationBudget.ts:18-60`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/tool/verify/verificationBudget.ts#L18-L60)
- [`src/kernel/adapters/tool/verify/verificationBudget.ts:73-89`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/tool/verify/verificationBudget.ts#L73-L89)
- [`src/kernel/adapters/tool/verify/verificationBudget.ts:117-137`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/tool/verify/verificationBudget.ts#L117-L137)
- [`src/kernel/adapters/tool/verify/selfVerifyPolicy.ts:35-55`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/tool/verify/selfVerifyPolicy.ts#L35-L55)
- [`tests/unit/verificationLifecycle.test.ts:30-58`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/unit/verificationLifecycle.test.ts#L30-L58)

**实施步骤**

1. 列出预占后未发出、已发出、已收到未写账、已结算四个中断点。对外只提供脱敏的原执行身份、命令标识、状态及允许操作。
2. 将查询和结算分开。锁外向原执行器取可信结果，锁内比较当前版本和原持有者，追加一次终态。查询不可用时保持待核对，给出可执行的人工处理步骤。
3. 保留共享父预算与执行者隔离。只有能证明没有派发时才应用既定释放规则，禁止按等待时长或更换命令自动返还次数。
4. 补进程重建、同一结果重复提交、两个实例抢占对账和写账失败的合同测试。新增持久化字段先支持旧记录读取，再切写入。

**逐项验收**

- [ ] **F05-1**　同一 actor 的未知尝试仍阻止重复派发，其他 actor 只能使用父预算剩余次数。
- [ ] **F05-2**　可信结论只记一次。旧失败不能通过更换命令解除，重新发起必须使用新编号。
- [ ] **F05-3**　缺少可信结果时能查到原因和安全下一步，重启前后次数一致。原 JsonlStorage 用例继续通过。

**现有回归入口**

```powershell
npm.cmd test -- tests/unit/verificationLifecycle.test.ts tests/unit/effectJournal.test.ts tests/unit/workflowStepVerification.test.ts
```

**回退与保护**　回退查询和界面时保留未决账本与阻止重复派发的逻辑。禁止删除账本、重置配额或把待核对标为成功。

[返回索引](#queue) · [查看关联需求](#trace) · [填写交接](#handoff)

### F02

**分次写入与单次补丁按同一最终范围验证**　·　P1　·　公开 SDK 已复现

建议责任模块为 runtime-core、tools、组合根。依赖 F01、F03。先确定 F05 的预算行为。关联需求 R07、R08、R09、R49。

**复现与限制**　两个文件初值均为 0。分次写入 index=10、answer=42，与一次 apply_patch 产生相同的两份目标文件。真实测试读取两份文件，断言 index 为 10 且 answer 属于 0 或 42。两轮均通过，审查也看见两个文件。分次写入最终 unproven-path-coverage，单补丁通过。

**原因与核对重点**　写后验证按照单步目标建计划，报告却覆盖双文件。第一次绑定已降为不确定，之后组合层见到整轮范围也不能倒推为成功。两种执行方式的最终文件相同，并未证明两个独立临时目录的版本摘要相同。

**优先定位**

- [`src/kernel/adapters/tool/verify/selfVerifyingToolPort.ts:201-235`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/tool/verify/selfVerifyingToolPort.ts#L201-L235)
- [`src/kernel/adapters/tool/verify/selfVerifyingToolPort.ts:406-432`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/tool/verify/selfVerifyingToolPort.ts#L406-L432)
- [`src/kernel/adapters/tool/verify/testEvidenceVerdict.ts:34-55`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/tool/verify/testEvidenceVerdict.ts#L34-L55)
- [`src/kernel/composition/agentStepAssembler.ts:363-383`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/composition/agentStepAssembler.ts#L363-L383)
- [`src/kernel/core/turnDiffTracker.ts:44-79`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/core/turnDiffTracker.ts#L44-L79)

**实施步骤**

1. 从主反例拆出双成功、第一轮失败、最后只覆盖一份文件三种夹具。记录每个时点的目标、计划编号和版本，确认 pre、工具执行、自验、post 的真实顺序。
2. 在现有差异跟踪器上提供不可变的回合快照。写后读回完成且无在途写入后冻结路径、代次、最终版本和补丁。不要创建第二个可写路径集合。
3. 区分单步反馈与最终证明。最后一次按全部目标预先建计划并执行的已验证结果可复用。只有局部结果时，在批准的剩余预算内调度一次最终检查。
4. 同一快照供审查与验证消费。保留路径精确匹配，不得用任意超集、事后换绑或拼接旧结果放行。旧失败只由同一目标的可信新结果解除。

**逐项验收**

- [ ] **F02-1**　jointBothPass 的分步与补丁两组均严格通过，审查与验证都指向各自最终版本。可用额度为 3 次，禁止突破额度。
- [ ] **F02-2**　hostCited 的 twoWrites 仍因只证明 answer 而拒绝。旧计划、版本中途改变、重复结果不得被复用。
- [ ] **F02-3**　先失败再修复时，保留失败历史，只有针对完整最终目标的有效复验才能解除。取消或预算耗尽不会派发额外命令。

**现有回归入口**

```powershell
npm.cmd test -- tests/contract/verifiedDelivery.test.ts tests/unit/turnVerificationEvidence.test.ts tests/unit/verificationLifecycle.test.ts tests/unit/selfVerifyingToolPortContract.test.ts tests/unit/verificationEvidenceVerdict.test.ts
```

**回退与保护**　如完整计划生成时机不可靠，退回明确的证据不足并保留局部反馈。禁止删除范围校验以消除误拦。

[返回索引](#queue) · [查看关联需求](#trace) · [填写交接](#handoff)

### F07

**区分测试命令成功和任务修复成功**　·　P2　·　内部已复现，指标含义待定

建议责任模块为 tools、过程记忆。依赖 F02、F03 的结论定义。关联需求 R08、R48。

**复现与限制**　写 a.ts，受控报告只覆盖 different.ts。writeReward 返回工具 ok、验证 inconclusive、已完成检查 0，过程样本却记录 passed=true。不能由此推断最终交付被放行。

**原因与核对重点**　原始命令反馈和计划绑定后的结论被不同消费者使用。若指标用于度量命令运行，原值可以成立。若作为修复成功样本，存在错误归因。先核对训练、统计和回放的真实消费方。

**优先定位**

- [`src/kernel/adapters/tool/verify/selfVerifyingToolPort.ts:230-246`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/tool/verify/selfVerifyingToolPort.ts#L230-L246)
- [`src/kernel/adapters/tool/verify/selfVerifyingToolPort.ts:322-341`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/tool/verify/selfVerifyingToolPort.ts#L322-L341)
- [`src/kernel/adapters/tool/verify/selfVerifyingToolPort.ts:421-466`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/tool/verify/selfVerifyingToolPort.ts#L421-L466)
- [`src/contracts/ports/memory/processReward/stepRewardSample.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/contracts/ports/memory/processReward/stepRewardSample.ts)
- [`src/kernel/adapters/memory/processRewardStore.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/memory/processRewardStore.ts)

**实施步骤**

1. 从 StepRewardSample 到存储和消费方查清 passed 的语义，给已有数据补充版本解释。
2. 保留工具成功、命令通过、范围已证实、任务可交付四个维度。修复收益只消费匹配原目标和最终版本的已证明结论，命令统计单列。
3. 对旧样本缺少的证据保留未知。独立检查错误奖励是否进入检索排序、统计或回放。

**逐项验收**

- [ ] **F07-1**　错误文件、退出零但无用例、截断或错号不产生修复成功样本。
- [ ] **F07-2**　可信结果只记一次。工具已执行但审查有阻塞时，命令指标与最终交付状态能分别解释。
- [ ] **F07-3**　旧样本可读，不将历史原始成功强制改成业务成功；样本保存失败不改变实际测试结论。

**现有回归入口**

```powershell
npm.cmd test -- tests/unit/selfVerifyingToolPortContract.test.ts tests/unit/verificationEvidenceVerdict.test.ts tests/unit/workflowStepVerification.test.ts
```

**回退与保护**　若旧统计消费者不兼容，先停止向修复指标写入缺乏证据的样本，保留原始命令统计和版本说明。

[返回索引](#queue) · [查看关联需求](#trace) · [填写交接](#handoff)

### F06

**说明工作区快照证明范围与不可用原因**　·　P1　·　内部已复现边界

建议责任模块为 工作区适配器、policy-safety、宿主。与 F01 并行。最终接入 F02 的快照。关联需求 R14、R34、R35。

**复现与限制**　临时 Git 仓库含安装标记。单独更改被忽略依赖的实现文件或新增 .env.local，摘要未变。修改已跟踪源文件则摘要变化。在其他已有文件之外再加入 32 MiB 文件，观察值为 undefined。未证明本仓已超限，也未证明所有忽略路径均无影响。

**原因与核对重点**　工作区修订值按清单、文件身份与内容计算，依赖目录选择安装标记，扫描有上限。它能证明有限的文件视图，不能单独证明完整执行环境。危险在于调用方把两者当成相同保证。

**优先定位**

- [`src/kernel/adapters/workspace/workspaceRevision.ts:39-75`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/workspace/workspaceRevision.ts#L39-L75)
- [`src/kernel/adapters/workspace/workspaceRevision.ts:97-135`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/workspace/workspaceRevision.ts#L97-L135)
- [`src/kernel/adapters/workspace/gitWorkspaceSnapshot.ts:410-411`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/workspace/gitWorkspaceSnapshot.ts#L410-L411)
- [`src/kernel/util/conditionalFileSet.ts:14`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/util/conditionalFileSet.ts#L14)
- [`src/kernel/util/workspaceFileWalker.ts:55`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/util/workspaceFileWalker.ts#L55)
- [`src/kernel/adapters/sandbox/isolationGuard.ts:20-47`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/sandbox/isolationGuard.ts#L20-L47)

**实施步骤**

1. 先明确 workspaceRevision 的清单、未覆盖输入和失败原因。区分文件数、总字节、读取冲突、链接风险、取消与路径变化。
2. 需要可复现环境时，由可信宿主另行提供工具链、安装证明或镜像版本以及非秘密策略身份。把执行环境证明与工作区摘要分开验证。
3. 禁止读取所有忽略文件或输出秘密及可猜测的秘密摘要。缺少环境证明时仅对需要该证明的策略拒绝，公开状态清晰区分。
4. 在固定输入上记录清单枚举、内容摘要和复核耗时。只有出现瓶颈再考虑有界缓存，逐项与无缓存基线对照。

**逐项验收**

- [ ] **F06-1**　正常源文件变化仍失效，忽略输入的变化不会被文案误述为全部环境稳定。强制环境证明缺失时拒绝。
- [ ] **F06-2**　按当前总量上限的下方、边界和超出分别检查，计入既有文件大小。超界明确报原因，不提高上限。
- [ ] **F06-3**　同长度替换、并发变化、链接、取消、不同根隔离继续满足原行为。审计材料不包含环境秘密。

**现有回归入口**

```powershell
npm.cmd test -- tests/unit/workspaceRevision.test.ts tests/unit/verificationIsolation.test.ts tests/contract/isolationGuard.test.ts tests/unit/gitWorkspaceSnapshotSymlink.test.ts
```

**回退与保护**　保留原有有界读取和无摘要就拒绝的逻辑。新环境证明不可用时标未知，不能回退为默认可信。

[返回索引](#queue) · [查看关联需求](#trace) · [填写交接](#handoff)

### F04

**支持有授权的多目录验证和逐项汇总**　·　P1　·　能力缺口，现有拒绝合理

建议责任模块为 tools、contracts、宿主。依赖 F02、F03、F05、F06。关联需求 R04、R07、R12。

**复现与限制**　在 left 和 right 各放一个带测试脚本和锁文件的包。已生成两项零缺口计划。一条根目录报告即使列出两个文件，也只得到 missing-required-checks、完成 0/2。单份不匹配报告应该继续拒绝。

**原因与核对重点**　现有计划支持按目录分组，单份摘要以根目录和一项检查为前提。把计数条件从等于一改成大于零不能证明每一项都执行过。预览接口明确不运行命令。

**优先定位**

- [`src/kernel/adapters/tool/verify/selfVerifyCommandDetector.ts:22-34`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/tool/verify/selfVerifyCommandDetector.ts#L22-L34)
- [`src/kernel/adapters/tool/verify/selfVerifyCommandDetector.ts:56-84`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/tool/verify/selfVerifyCommandDetector.ts#L56-L84)
- [`src/kernel/adapters/tool/verify/testEvidenceVerdict.ts:39-55`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/tool/verify/testEvidenceVerdict.ts#L39-L55)
- [`src/kernel/adapters/tool/verify/testEvidenceVerdict.ts:97-105`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/tool/verify/testEvidenceVerdict.ts#L97-L105)
- [`src/foundation/completionEvidence.ts:15-20`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/foundation/completionEvidence.ts#L15-L20)
- [`src/foundation/completionEvidence.ts:35-40`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/foundation/completionEvidence.ts#L35-L40)
- [`src/contracts/ports/runtime/completionGate/verificationPlan.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/contracts/ports/runtime/completionGate/verificationPlan.ts)
- [`src/contracts/ports/runtime/completionGate/verificationSummary.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/contracts/ports/runtime/completionGate/verificationSummary.ts)

**实施步骤**

1. 先增加多项摘要的读路径与版本化固定样本，保留旧单项解码和旧消费者安全拒绝。定义每项目录、命令标识、目标、计划版本、尝试编号和执行结果。
2. 宿主先预览，再逐项审批。执行前复核真实目录、包管理器、脚本与隔离条件。不得借上级脚本、自动更换工具链或直接执行模型建议。
3. 首版串行执行，共用父预算。按预先冻结的检查身份逐一建立结果，拒绝重复计数，发生版本变化不拼接不同版本的结果。
4. 所有必跑项均有匹配成功证据且无缺口才汇总通过。明确拒绝、未运行、失败或未知的检查，更新公开签名、历史回放、CI 和协议样本。

**逐项验收**

- [ ] **F04-1**　规划不执行命令，不写工作区。两包两份授权且匹配的结果完成 2/2。
- [ ] **F04-2**　根报告、重复同项、换目录、漏一项、旧版本、缺少授权、锁文件冲突或预算不足都不能冒充完整通过。
- [ ] **F04-3**　旧单项记录仍可读。旧读取端遇到新格式不能错误显示已通过。父任务和子任务共用总次数。

**现有回归入口**

```powershell
npm.cmd test -- tests/unit/verificationPlan.test.ts tests/contract/verificationPlan.test.ts tests/contract/verificationReporter.test.ts tests/unit/verificationLifecycle.test.ts tests/unit/deliveryReport.test.ts
```

**回退与保护**　分开部署读取与执行。先停新派发，继续读取历史明细和未决结果。回退后多项计划仍应明确返回未完成。

[返回索引](#queue) · [查看关联需求](#trace) · [填写交接](#handoff)

### F08

**后台任务定义更新不能继承旧执行成功**　·　P1　·　内部调度器已复现三例

建议责任模块为 extensions-autonomy、调度存储。独立，可与 F01 并行。关联需求 R38、R42。

**复现与限制**　① v1 失败待重试时同名改成 v2，回调收到 v2 却沿用同一幂等键并记为第 2 次。② v1 派发中改成 v2，按名称对账成功，未执行的 v2 得到 lastRun。③ 执行中 markRun 后真实回调失败，最后只有成功记录。该组件目前没有公开导出。

**原因与核对重点**　定义覆盖保留旧周期、尝试、失败和重试状态。正常租约路径已有定义校验，人工成功与对账仅用名称和作用域定位，旧结果可影响当前定义。

**优先定位**

- [`src/kernel/automation/routineScheduler.ts:95-129`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/automation/routineScheduler.ts#L95-L129)
- [`src/kernel/automation/routineScheduler.ts:150-161`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/automation/routineScheduler.ts#L150-L161)
- [`src/kernel/automation/routineScheduler.ts:172-201`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/automation/routineScheduler.ts#L172-L201)
- [`src/kernel/automation/routineScheduler/routineClaim.ts:9-18`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/automation/routineScheduler/routineClaim.ts#L9-L18)
- [`src/kernel/automation/routineScheduler.ts:369-386`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/automation/routineScheduler.ts#L369-L386)
- [`src/kernel/automation/routineScheduler.ts:469-502`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/automation/routineScheduler.ts#L469-L502)
- [`src/kernel/automation/routineStore.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/automation/routineStore.ts)
- [`src/kernel/automation/routineStore/routineStoreData.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/automation/routineStore/routineStoreData.ts)

**实施步骤**

1. 先把三种竞态改成可控屏障的持久化测试，同时保留同一周期合法重试共用键、每次尝试编号不同的正例。
2. 最小修复在活跃、待核对或等待重试期间拒绝无身份的覆盖及人工成功。必要时提供显式安全取消旧重试的操作，保留旧失败。
3. 定义使用不可复用的身份和递增版本。幂等键绑定作用域、定义版本与触发周期。尝试编号独立。修改再改回、删除后重建都不复用旧身份。
4. 完成、失败、人工对账、超时都在原存储事务中做身份条件更新。旧版本只结算旧历史，不能推进新定义。无身份的旧未决记录隔离待核，阻止旧进程继续覆盖新格式。

**逐项验收**

- [ ] **F08-1**　retryDefinition 被明确拒绝覆盖或生成新版本新键。相同定义同一触发周期重试仍复用键且尝试编号不同。
- [ ] **F08-2**　replacementReconcile 不得给未执行的新定义写 lastRun。迟到结果、改回旧参数、同名重建均不串用。
- [ ] **F08-3**　markDuringDispatch 不得吞掉真实失败。两个实例同时对账至多一笔有效提交，重复等价通知幂等，矛盾结论拒绝。
- [ ] **F08-4**　重启后定义版本与周期一致，历史待核记录仍可查询。

**现有回归入口**

```powershell
npm.cmd test -- tests/unit/routineScheduler.test.ts
```

**回退与保护**　先部署拒绝冲突的最小修复。格式升级失败时停止派发，保留新旧未决记录，禁止使用会覆盖新字段的旧写入器。

[返回索引](#queue) · [查看关联需求](#trace) · [填写交接](#handoff)

### F09

**隔离慢任务，逐项提交并有界关闭**　·　P2　·　静态风险，先验证

建议责任模块为 extensions-autonomy、任务生命周期。依赖 F08 运行身份。关联需求 R32、R42、R43。

**复现与限制**　当前先批量认领，再限并发执行，最后等待整批返回才 completeRuns。stop 清理周期定时器。未通过永久挂起的真实进程证明线上阻塞。

**原因与核对重点**　慢任务可能拖住快任务落盘，尚未执行的项也可能长时间持有租约。须先用可控时间与屏障证实，且明确 stop 现有含义，避免直接改变调用者预期。

**优先定位**

- [`src/kernel/automation/routineScheduler.ts:239-242`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/automation/routineScheduler.ts#L239-L242)
- [`src/kernel/automation/routineScheduler.ts:272-315`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/automation/routineScheduler.ts#L272-L315)
- [`src/kernel/automation/routineScheduler.ts:321-345`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/automation/routineScheduler.ts#L321-L345)
- [`src/kernel/automation/routineScheduler/routineClaim.ts:9-18`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/automation/routineScheduler/routineClaim.ts#L9-L18)
- [`tests/unit/routineScheduler.test.ts:973`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/unit/routineScheduler.test.ts#L973)

**实施步骤**

1. 并发设为 2，任务 A 等待受控屏障，B 立即成功，C 排队。用第二实例读取存储，检查 A 释放前 B 是否持久化、C 是否被不必要占用。测试有截止时间，结束时释放屏障。
2. 若等待符合实测，只按空闲槽位领任务。单项终态持久化成功后移出续租集合，拒绝过期持有者提交。续租不得重叠覆盖刚完成的终态。
3. 保留 stop 现有停止轮询语义，按需要提供显式停止接收、等待在途、请求取消和超时转待核对的过程。不把请求取消当作副作用未发生。

**逐项验收**

- [ ] **F09-1**　A 被阻塞时 B 已有终态，C 能按空闲槽位继续，未超过并发限制。
- [ ] **F09-2**　关闭后不认领新任务，在途任务可确认完成或明确待核对，无残留心跳，租约丢失后拒绝旧提交。
- [ ] **F09-3**　若原实现已满足目标，保留反证和合同测试，关闭风险项，不为猜测改队列。

**现有回归入口**

```powershell
npm.cmd test -- tests/unit/routineScheduler.test.ts
```

**回退与保护**　并发调度变更可回滚到较保守的领取策略，但保留 F08 的身份检查。已派发且结果未知的任务不得自动重试。

[返回索引](#queue) · [查看关联需求](#trace) · [填写交接](#handoff)

### F10

**明确替换存储的会话锁及回滚合同**　·　P1 条件性　·　静态风险，未复现内置死锁

建议责任模块为 persistence、存储端口。可直接做合同验证。关联需求 R10、R11、R16。

**复现与限制**　checkpointRollbackJournal 持有会话锁后读取、保存或执行 rewind，部分后端的普通方法也有会话锁。StoragePort 注释要求串行，未明确同一调用链嵌套进锁的条件。此前已修复的事件追加问题不重复计入。

**原因与核对重点**　替代后端若使用不可重入锁，组合操作可能自等待。只靠全局布尔标记跳过锁，会误放其他并发请求。

**优先定位**

- [`src/contracts/ports/memory/storage/storagePort.ts:10-11`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/contracts/ports/memory/storage/storagePort.ts#L10-L11)
- [`src/kernel/adapters/storage/checkpointRollbackJournal.ts:57-83`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/storage/checkpointRollbackJournal.ts#L57-L83)
- [`src/kernel/adapters/storage/checkpointRollbackJournal.ts:100-130`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/storage/checkpointRollbackJournal.ts#L100-L130)
- [`src/kernel/adapters/storage/memoryStorage.ts:28-51`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/storage/memoryStorage.ts#L28-L51)
- [`src/kernel/adapters/storage/sqliteStorage.ts:73-107`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/storage/sqliteStorage.ts#L73-L107)
- [`src/kernel/core/loop/eventPersister.ts:88-112`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/core/loop/eventPersister.ts#L88-L112)

**实施步骤**

1. 设计最小替代存储，嵌套进入同一会话时显式报告冲突。带上界执行预览、提交和恢复，记录获取顺序，不让用例卡死。
2. 若按当前架构必须重入，在端口明确同一调用链、同一会话的授权范围及释放规则。可行时让持锁回调使用显式受限读写视图，回调结束后视图失效。
3. 用同一合同覆盖内置后端与替代后端。不要为了避免等待把提交、回执或 rewind 随意移出一致性边界。

**逐项验收**

- [ ] **F10-1**　同调用链可完成，另一个请求不能穿透锁，不同会话不相互阻塞。异常后可再次获取。
- [ ] **F10-2**　在准备、提交、rewind 与清理阶段分别中断，恢复后事件顺序、文件和回执一致，不重复执行。
- [ ] **F10-3**　已有内置后端回归通过。若替换实现未遵守明确合同，记录适配要求而非给内核定性为已死锁。

**现有回归入口**

```powershell
npm.cmd test -- tests/unit/checkpointRecoverySafety.test.ts tests/unit/checkpointRollbackDirection.test.ts tests/unit/sessionAppendConflict.test.ts tests/contract/rollbackTombstone.test.ts
```

**回退与保护**　优先补端口约定和测试。若更换事务形态需要退回，保留原子提交及同一会话隔离，禁止关闭锁校验。

[返回索引](#queue) · [查看关联需求](#trace) · [填写交接](#handoff)

### F11

**强制审计宿主需要明确的关闭与留证结果**　·　P1 条件性　·　静态风险，依赖宿主策略

建议责任模块为 bootstrap、audit-receipts、CI 宿主。先区分可选与强制留证。关联需求 R20、R32、R36、R37、R49。

**复现与限制**　关闭复用同一 Promise，drain 对运行中与预留会话有等待上限，多个适配器后续逐个 await，部分错误仅记日志。DeliveryReport 可显示 certificateError。CI 输出超时无法代表执行和关闭的总时限。没有实测真实审计记录丢失。

**原因与核对重点**　已有 CI 对抛出的关闭错误有保护。应重点验证内层捕获后未传到宿主的错误、未确认留存和不配合取消的出口。可选审计失败与强制审计失败的政策不同。

**优先定位**

- [`src/kernel/bootstrap/attestKernel.ts:507-518`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/bootstrap/attestKernel.ts#L507-L518)
- [`src/kernel/bootstrap/attestKernel.ts:584-628`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/bootstrap/attestKernel.ts#L584-L628)
- [`src/kernel/bootstrap/attestKernel.ts:629-670`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/bootstrap/attestKernel.ts#L629-L670)
- [`src/kernel/bootstrap/deliveryReport.ts:8-20`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/bootstrap/deliveryReport.ts#L8-L20)
- [`examples/ci.mjs:76-118`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/examples/ci.mjs#L76-L118)
- [`examples/ci.mjs:142-195`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/examples/ci.mjs#L142-L195)
- [`tests/contract/ciHost.test.ts:131-165`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/contract/ciHost.test.ts#L131-L165)

**实施步骤**

1. 注入拒绝、延迟和不配合取消的插件、回执和事件出口，分别观察公开状态、返回值、日志与最终退出码。先确定宿主是否要求证据。
2. 让强制留证宿主等待必要签证、核验及落盘确认后再发布唯一终态。未评估、失败、超时和未知分别可见。已有首个失败与保存事实不能被后续清理错误覆盖。
3. 由组合层传递总截止时间及各资源剩余时间，保持关键审计步骤的同步顺序。只在可取消端口上发取消，非合作边界保留真实未知状态。
4. 保留 close 幂等性，提供明确的逐出口结果记录。避免在核心读取环境、默认启用新策略或让日志带出秘密。

**逐项验收**

- [ ] **F11-1**　审计可选和强制两种策略均有用例。强制模式中签证失败、未确认或 flush 失败均不能成功退出。
- [ ] **F11-2**　运行中关闭、加载中关闭、重复关闭、输出背压均在预期边界内结束，只发布一份最终报告。
- [ ] **F11-3**　关键错误可追踪但不泄露异常原文。回调超时不能冒充资源已释放或允许重发。

**现有回归入口**

```powershell
npm.cmd test -- tests/unit/closeLifecycle.test.ts tests/contract/ciHost.test.ts tests/contract/receiptsVerificationSurface.test.ts tests/unit/deliveryReport.test.ts
```

**回退与保护**　若强制审计依赖未就绪，停止该宿主的自动交付，保留可诊断状态。不可悄悄切换到可选模式。

[返回索引](#queue) · [查看关联需求](#trace) · [填写交接](#handoff)

### F12

**分开首轮配对统计、全轮完整性与放行结论**　·　P1 评测　·　源码可推导，待 CLI 对照

建议责任模块为 evaluation-ops、评测脚本。可直接开始。关联需求 R33、R46、R47、R48、R50。

**复现与限制**　用一题三轮的合法输入，仅保留首轮双边成功且无安全失败。源码推导首轮 missing 可为 0，absentTrials 为 2，普通 --paired 仍可能退出 0。严格 --require-left 已有批准摘要与全轮完整性检查。这个例子没有作为本轮 CLI 实跑结果。

**原因与核对重点**　首轮胜负以每题第一次为分母，成功次数和费用按所有试次统计。风险来自使用普通统计命令的退出码作为完整放行依据。保留首轮指标与现有严格语义。

**优先定位**

- [`scripts/eval/lib/pairedEvaluation.ts:47-98`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/scripts/eval/lib/pairedEvaluation.ts#L47-L98)
- [`scripts/eval/lib/pairedEvaluation.ts:101-139`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/scripts/eval/lib/pairedEvaluation.ts#L101-L139)
- [`scripts/eval/longTasksCompare.ts:143-161`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/scripts/eval/longTasksCompare.ts#L143-L161)
- [`tests/unit/pairedEvaluation.test.ts:38-73`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/unit/pairedEvaluation.test.ts#L38-L73)
- [`tests/unit/pairedEvaluation.test.ts:91-133`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/unit/pairedEvaluation.test.ts#L91-L133)

**实施步骤**

1. 复用现有合法实验夹具。先在完整输入上跑普通和严格模式，再仅删除后两轮，用与实验输入独立管理的可信批准摘要区分摘要不符与重复缺失。
2. 分别输出首轮、所有重复和是否允许验收。列 planned、observed、absent、skipped、invalid 及安全失败的计量单位。普通命令保留统计能力，完整放行消费者必须按严格模式判断。
3. 冻结两边权限、环境和预算，内核比较再固定模型和端点。未知成本不填零，同题重复先在任务内聚合。控制样本不可作为产品优劣证明。

**逐项验收**

- [ ] **F12-1**　首轮完整后两轮缺失时，首轮统计可展示，全轮明确不完整，严格命令退出非零。首轮缺失也不能用第二轮补位。
- [ ] **F12-2**　一题重复编号、不兼容条件、缺失或错误批准摘要、安全失败、未知成本分别断言报告与真实进程退出码。
- [ ] **F12-3**　完整且满足原验收要求的非控制样本仍可通过。若现有消费者已经正确使用严格模式，补显式说明和反例即可。

**现有回归入口**

```powershell
npm.cmd test -- tests/unit/pairedEvaluation.test.ts tests/unit/pairedEffectSizeEstimator.test.ts tests/unit/pairedSignificanceTest.test.ts
```

**回退与保护**　旧报告继续读取并标注统计范围。无法判断全轮完整性时不允许正式验收，不弱化现有严格分支。

[返回索引](#queue) · [查看关联需求](#trace) · [填写交接](#handoff)

### G01

**恢复仓库完整验证并保留原质量阈值**　·　发布阻塞　·　相同源码树整链退出 1

建议责任模块为 各修改模块、发布维护者。定位可立即开始，最终验收在选定修复合入后。关联需求 R20、R48、R50。

**复现与限制**　同树原始 verify 有 1129 个测试文件通过，8311 个用例通过、3 个跳过。函数 9250/9352 为 98.90%，低于 99%。分支 34682/35557 为 97.53%，低于 98%。selfVerifyingToolPort.ts 行 96.93%，低于 97%。

**原因与核对重点**　现有摘要只证明三项指标不足，无法标定每条缺失分支。分母固定时至少还需覆盖 9 个函数和 164 个分支。实际分母随修改变化，不能把数量作为行为验收标准。

**优先定位**

- [`package.json:97-100`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/package.json#L97-L100)
- [`vitest.config.ts:35-41`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/vitest.config.ts#L35-L41)
- [`vitest.config.ts:95`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/vitest.config.ts#L95)
- [`src/kernel/adapters/tool/verify/selfVerifyingToolPort.ts:421-466`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/tool/verify/selfVerifyingToolPort.ts#L421-L466)

**实施步骤**

1. 先核对 node、npm.cmd 实际路径、版本和已安装依赖。保留已有配置、锁文件与原始失败记录，在一致环境核实。
2. 原测试集合与配置不变，另将详细覆盖报告写到工程外缓存，按文件和分支定位未覆盖行为。优先补本计划中的反例，以及错误、取消、超时和并发分支。
3. 每个用例断言可观察行为，保留原失败、安全阈值和跳过原因。模块回归后，按受影响的公开面检查类型、架构、配置和历史兼容。
4. 在最终干净源码树执行 npm.cmd run verify 并读取末尾。保存提交、树、开始结束时间、整链退出码及最后完成阶段。若失败，按真实首个失败恢复处理。

**逐项验收**

- [ ] **G01-1**　原有三项及其他阈值均通过，原命令整链退出 0，日志包含 stress 和 verify:surface 的实际执行。
- [ ] **G01-2**　不得修改阈值、添加覆盖忽略、跳过失败用例或将拆分检查拼成整链通过。记录原有 3 个跳过项的实际状态。
- [ ] **G01-3**　F01 与 F02 的公开入口正反例均有独立验收记录。覆盖率通过不能代替行为验收。

**现有回归入口**

```powershell
npm.cmd test -- tests/unit/selfVerifyingToolPortContract.test.ts tests/unit/turnVerificationEvidence.test.ts tests/unit/verificationLifecycle.test.ts
```

**回退与保护**　任一发布必要检查仍失败时保留阻塞和完整日志。不回写安装元数据、不放宽门禁、不声明正式发布就绪。

[返回索引](#queue) · [查看关联需求](#trace) · [填写交接](#handoff)

## TRACE

### 需求与回归入口

每行给出需求、风险、代码落点、相邻测试和验收动作。F 或 G 关闭后仍要按本行核对整体需求。未关联工单的条目先核实差距，再决定是否需要改代码。测试名表示现有切入点，尤其是度量、真实编辑器、隔离后端和跨语言场景，仍需新增对应场景与独立证据。

以项目根为起点，测试路径可接在 `npm.cmd test --` 之后。下列链接均固定到审查提交。

### 基础架构与配置

| 需求 | 处理方式与关联项 | 关注点和验收动作 | 代码与相邻测试 |
| --- | --- | --- | --- |
| **R01** 固定内核与应用职责 | 保留并回归 | 应用需求逐渐进入 SDK 时会扩大启动依赖。以同一小任务分别通过 SDK 与宿主适配器运行，核对结果、取消与释放，纯 SDK 导入不启动宿主服务。 | [`attestKernel.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/bootstrap/attestKernel.ts) · [`package.json`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/package.json) · [`embedOneCall.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/contract/embedOneCall.test.ts) |
| **R02** 保持单向依赖 | 保留并回归 | 无导入环不能证明运行数据一致。新观察器只能由组合层装配。故意引入 core 到具体适配器的类型引用，门禁必须拒绝。 | [`agentStepAssembler.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/composition/agentStepAssembler.ts) · [`turnCompletionJudge.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/core/loop/turnCompletionJudge.ts) · [`adapterCombinationGuard.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/contract/adapterCombinationGuard.test.ts) |
| **R03** 量化真实扩展的改动面 | 先做度量 | 单凭文件数无法判断新增一个工具的代价。选一个只读工具和一个可写工具做隔离演练，记录必须修改的模块、审批、跟踪和审计接线，新增后重跑边界检查。 | [`OPTIMIZATION_BACKLOG.md`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/docs/OPTIMIZATION_BACKLOG.md) · [`adapterCombinationGuard.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/contract/adapterCombinationGuard.test.ts) |
| **R04** 发布契约与迁移清单 | P1 待核对 [F04](#f04) | 多检查摘要会改变稳定消费者判断。冻结已发布版本样本，先让读取端接受单检查旧格式和新格式。旧读取端遇到未知格式不得显示通过。 | [`agentResult.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/contracts/ports/runtime/agent/agentResult.ts) · [`package.json`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/package.json) · [`sdkPackage.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/contract/sdkPackage.test.ts) |
| **R05** 让用户查到能力的真实状态 | P2 待核对 | 配置开启、依赖可发现和真实可运行可能不同。按能力输出配置状态、最近探测时间、可用性和拒绝原因。模拟缺二进制和策略拒绝，结果可区分。 | [`kernelCapabilityReader.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/bootstrap/kernelCapabilityReader.ts) · [`sdkPackage.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/contract/sdkPackage.test.ts) · [`runtimePortFailures.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/contract/runtimePortFailures.test.ts) |
| **R06** 统一说明配置来源 | P2 待核对 | 用户需要知道实际取值来自哪一层。从启动快照投影来源与覆盖次序。文件和环境冲突用例应能解释最终取值，错误消息和日志不带秘密。 | [`attestConfigInput.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/bootstrap/attestConfigInput.ts) · [`toolSafetySlice.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/config/slices/toolSafetySlice.ts) · [`configSnapshotComposer.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/unit/config/configSnapshotComposer.test.ts) |

### 交付、测试与恢复

| 需求 | 处理方式与关联项 | 关注点和验收动作 | 代码与相邻测试 |
| --- | --- | --- | --- |
| **R07** 公开最终版本的验证证据 | 关联验收 [F01](#f01) [F02](#f02) [F03](#f03) [F04](#f04) | 最终证据由单次写入计划和本轮计划分别绑定。验证摘要包含冻结计划、每项尝试与最终版本。对同一结果从 SDK、历史回放和 CI 读取均得到相同结论。 | [`testEvidenceVerdict.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/tool/verify/testEvidenceVerdict.ts) · [`turnRunner.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/core/turnRunner.ts) · [`verifiedDelivery.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/contract/verifiedDelivery.test.ts) |
| **R08** 失败修复后有界复验 | 关联验收 [F02](#f02) [F03](#f03) [F05](#f05) [F07](#f07) | 修好后重验仍可能被旧失败或未决尝试阻塞。在剩余预算内优先覆盖失败目标。对失败、有效修复、一次通过及中断重建分别断言次数和 blocker。 | [`turnCompletionJudge.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/core/loop/turnCompletionJudge.ts) · [`verificationBudget.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/tool/verify/verificationBudget.ts) · [`verificationLifecycle.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/unit/verificationLifecycle.test.ts) |
| **R09** 明确差异完整性与审查覆盖 | 关联验收 [F01](#f01) [F02](#f02) | 扩展写入能漏出差异集合。区分零变化、已证明、未知。混合写入、先后顺序互换、未知后再已知三个负例都不能误判完整。 | [`turnDiffHooks.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/diff/turnDiffHooks.ts) · [`turnDiffTracker.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/core/turnDiffTracker.ts) · [`turnVerificationEvidence.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/unit/turnVerificationEvidence.test.ts) |
| **R10** 支持可预览、可冲突检测的代码恢复 | 关联验收 [F10](#f10) | 预览到应用之间存在并发修改窗口。在提交时重验预览版本、所有权和用户冲突。更改任一文件后旧预览拒绝，未选文件保持不变。 | [`attestKernel.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/bootstrap/attestKernel.ts) · [`checkpointManager.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/storage/checkpointManager.ts) · [`checkpointWorkspaceRestore.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/unit/checkpointWorkspaceRestore.test.ts) |
| **R11** 区分续跑、撤销和回退对话 | P1 待核对 [F10](#f10) | 续跑、会话回退与工作区恢复的作用面不同。分别发布操作影响清单，测试只回退会话不会改变文件，只恢复文件不会暗删历史。 | [`turnRunner.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/core/turnRunner.ts) · [`checkpointManager.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/storage/checkpointManager.ts) · [`interruptResume.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/contract/interruptResume.test.ts) |
| **R12** 按受影响模块选择检查命令 | 关联验收 [F04](#f04) | 多个目录的建议无法由一份根报告完成。计划逐包授权、执行、计数。两包一份报告拒绝，两份匹配报告通过，预览不能执行命令。 | [`selfVerifyCommandDetector.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/tool/verify/selfVerifyCommandDetector.ts) · [`turnEndCompletionGate.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/tool/verify/turnEndCompletionGate.ts) · [`verificationPlan.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/contract/verificationPlan.test.ts) |
| **R13** 区分审查是否运行及审查结论 | 关联验收 [F01](#f01) | 未审查可能被显示为无须审查。展示状态、范围、阻塞数、审查者来源和补丁标识。无 diff、未知、被跳过、有发现分别验收。 | [`reviewDiffTool.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/tool/verify/reviewDiffTool.ts) · [`runtime.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/composition/runtime.ts) · [`turnVerificationEvidence.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/unit/turnVerificationEvidence.test.ts) |
| **R14** 精确交付补丁 | 关联验收 [F01](#f01) [F06](#f06) | 工作区已有用户改动，路径集合不足以证明归属。记录写前基线与写后实际摘要，输出本轮补丁。预先脏文件保留用户改动，无法分离时标冲突。 | [`turnDiffTracker.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/core/turnDiffTracker.ts) · [`worktreeOps.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/subagent/worktreeOps.ts) · [`turnDiffReset.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/unit/turnDiffReset.test.ts) |

### 宿主与协议

| 需求 | 处理方式与关联项 | 关注点和验收动作 | 代码与相邻测试 |
| --- | --- | --- | --- |
| **R15** 首次启动给出就绪报告 | P2 待核对 | 首次运行失败原因需要定位到具体依赖。对必需和可选能力分别给出就绪结果及解决方式。禁网时不隐式联网探测，无密钥时不暴露环境内容。 | [`kernelCapabilityReader.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/bootstrap/kernelCapabilityReader.ts) · [`attestKernelCapabilities.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/bootstrap/attestKernelTypes/attestKernelCapabilities.ts) · [`sdkConfigValidation.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/contract/sdkConfigValidation.test.ts) |
| **R16** 统一宿主操作语义 | P1 待核对 [F05](#f05) [F10](#f10) | 会话恢复与连接重订阅是不同操作。定义快照高水位、在途工具和审批重放。重连四个时点后每个调用只产生一个终态。 | [`attestKernel.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/bootstrap/attestKernel.ts) · [`agentResumeGate.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/core/agent/agentResumeGate.ts) · [`sessionReplay.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/contract/sessionReplay.test.ts) |
| **R17** 接入真实编辑器现场 | P2 待核对 | 磁盘内容与未保存缓冲区可能不同。宿主传入文档版本、选区、诊断及来源。版本变化拒绝按旧数据写入，缺失编辑器上下文时明确降级。 | [`attestKernel.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/bootstrap/attestKernel.ts) · [`fileAttachment.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/contracts/ports/model/fileAttachment.ts) · [`contextAssemblerAttachmentGuard.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/unit/contextAssemblerAttachmentGuard.test.ts) |
| **R18** 保持同一进程的受控交互 | P2 待核对 | 交互输入、后台任务与短命令需要区分。输入绑定会话、进程实例和单调序号。错误进程、已退出进程、超时及取消后输入均拒绝。 | [`shellInteractiveTool.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/tool/shell/shellInteractiveTool.ts) · [`shellJobTool.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/tool/shell/shellJobTool.ts) · [`shellInteractiveTool.coverage.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/coverage/wave5/tools/shellInteractiveTool.coverage.test.ts) |
| **R19** 历史位置分叉与插话 | P1 待核对 | 公开 fork 按源会话接收，历史锚点需要清晰合同。加入父事件锚点与剩余约束，分支和插话用顺序号定位。压缩后重建结果一致，审批不串用。 | [`agent.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/core/agent.ts) · [`steeringQueue.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/core/steering/steeringQueue.ts) · [`steeringQueueBounds.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/unit/steeringQueueBounds.test.ts) |
| **R20** 无头运行结果可被 CI 判读 | 关联验收 [F01](#f01) [F11](#f11) [G01](#g01) | 任务、审查、测试、强制留证和命令退出可能不同步。从真实子进程校验一次机器输出、退出码和可采取动作。模拟写输出失败、签证失败及完整门禁失败。 | [`ci.mjs`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/examples/ci.mjs) · [`deliveryReport.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/bootstrap/deliveryReport.ts) · [`ciHost.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/contract/ciHost.test.ts) |
| **R21** 非 Node 消费者的版本契约 | P2 待核对 | TypeScript 类型不能替代跨语言线上的版本协商。按已有协议生成版本化样本，至少用一个非 Node 消费者验证取消、分页、错误和未知字段处理。 | [`acpServer.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/protocols/acp/acpServer.ts) · [`sdkClient.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/rpc/sdkClient.ts) · [`acpServer.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/unit/acpServer.test.ts) |

### 上下文、检索与工具

| 需求 | 处理方式与关联项 | 关注点和验收动作 | 代码与相邻测试 |
| --- | --- | --- | --- |
| **R22** 以真实补丁验证符号查找 | 先做度量 | 能构建符号地图不代表能找到实际要改的文件。冻结历史任务，记录第一次命中、前 k 项召回、耗时与错误路径。真实目标补丁仅供离线打分。 | [`repoMap.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/context/repoMap/repoMap.ts) · [`repoMapSymbols.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/unit/repoMapSymbols.test.ts) |
| **R23** 有证据才改变检索默认值 | 先做度量 | 关系图对不同语言和仓库规模的收益未定。分语言、规模对照开关图检索，衡量成功率、无关修改、消耗与 p95。无稳定收益保留原默认。 | [`retrievalAblation.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/retrieval/retrievalAblation.ts) · [`layeredCodeGraph.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/context/layeredCodeGraph.ts) · [`evalRetrievalWiring.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/contract/evalRetrievalWiring.test.ts) |
| **R24** 跨压缩保留任务约束 | P1 待核对 | 压缩可能让任务约束和待处理动作脱节。同一上下文多次压缩重建，核对禁止项、批准范围、剩余预算及工具配对，确定性输出逐字节相同。 | [`contextCompactor.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/context/compaction/contextCompactor.ts) · [`compactionDeterminism.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/contract/compactionDeterminism.test.ts) |
| **R25** 解释每条指令的来源 | P2 待核对 | 多级指令覆盖需要可解释。返回每条有效指令的来源与被覆盖原因。父目录、子目录、同名、超限、信任级别冲突逐项校验。 | [`projectInstructions.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/context/projectInstructions.ts) · [`projectInstructionsLoadResult.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/contracts/ports/context/projectInstructionsLoadResult.ts) · [`projectInstructionsContainment.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/unit/projectInstructionsContainment.test.ts) |
| **R26** 长期记忆可追溯与纠错 | P2 待核对 | 长期事实可能过期或来自其他工作区。按来源、范围和版本保存，纠错时使旧检索项失效。验证删除后不再召回、跨项目不能命中。 | [`memoryStackAssembler.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/config/memoryStackAssembler.ts) · [`fileLongTermMemory.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/memory/fileLongTermMemory.ts) · [`fileLongTermMemoryCapacity.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/unit/fileLongTermMemoryCapacity.test.ts) |
| **R27** 按任务衡量工具发现率 | 先做度量 | 工具过多挤占上下文，漏选会阻塞任务。在同一题库记录首步可见、搜索后可见、实际选用和错误调用，受限工具不因搜索变为可执行。 | [`toolExposurePlanner.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/core/toolExposurePlanner.ts) · [`toolSearchTool.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/tool/meta/toolSearchTool.ts) · [`toolExposurePlanner.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/unit/toolExposurePlanner.test.ts) |
| **R28** 重能力的可用性与资源释放 | P2 待核对 | LSP、浏览器等重能力存在生命周期成本。按需初始化，记录启动、超时、不可用和释放。连续启停以后无残留句柄，未使用时不加载重依赖。 | [`lspProcessAdapter.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/lsp/lspProcessAdapter.ts) · [`playwrightBrowserSession.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/browser/playwrightBrowserSession.ts) · [`browserProcessLeak.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/unit/browserProcessLeak.test.ts) |

### 模型与运行预算

| 需求 | 处理方式与关联项 | 关注点和验收动作 | 代码与相邻测试 |
| --- | --- | --- | --- |
| **R29** 保持模型协议互换 | 保留并回归 | 不同供应商工具、取消和流式事件语义不同。复用传输层，协议编码独立。对固定事件输入核对工具 ID、流结束、异常和取消，能力缺失明确拒绝。 | [`modelTransportStack.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/model/modelTransportStack.ts) · [`modelCapabilityProbe.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/model/modelCapabilityProbe.ts) · [`modelStreamIntegrity.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/unit/modelStreamIntegrity.test.ts) |
| **R30** 模型故障切换有能力与计费证据 | P1 待核对 | 切换模型可能丢失所需能力或漏记费用。路由前验证工具与上下文等必需能力，已消耗额度不回退。主模型部分计费后故障，备用不得超总预算。 | [`modelRouter.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/model/modelRouter.ts) · [`costBudget.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/model/costBudget.ts) · [`costBudgetConcurrency.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/unit/costBudgetConcurrency.test.ts) |
| **R31** 流式中断不重复已经提交的动作 | P1 待核对 | 流式中断后的重试可能跨越副作用边界。区分尚未派发、已派发及结果未知。断流重连按调用身份复用结果，未知先对账，禁止盲重发。 | [`retryingModel.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/model/retryingModel.ts) · [`modelRouter.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/model/modelRouter.ts) · [`retryUsageMerge.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/unit/retryUsageMerge.test.ts) |
| **R32** 无人值守任务有总预算 | 关联验收 [F05](#f05) [F09](#f09) [F11](#f11) | 单项超时无法表明全任务有截止时间。从宿主传总截止时间及剩余额度，逐级扣减。回合、子任务、验证、清理均有上界并保留未决状态。 | [`verificationBudget.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/tool/verify/verificationBudget.ts) · [`preCompletionChecklist.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/autonomy/preCompletionChecklist.ts) · [`longHorizonVerifyGate.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/unit/longHorizonVerifyGate.test.ts) |
| **R33** 分阶段衡量端到端性能 | 关联验收 [F12](#f12) | 仅总耗时难以分辨慢点。记录首个有效响应、定位、首次编辑、验证和结束。分冷暖启动与任务类型统计，缺阶段保留空值。 | [`pairedEvaluation.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/scripts/eval/lib/pairedEvaluation.ts) · [`pairedEvaluation.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/unit/pairedEvaluation.test.ts) |

### 隔离、审计与组织策略

| 需求 | 处理方式与关联项 | 关注点和验收动作 | 代码与相邻测试 |
| --- | --- | --- | --- |
| **R34** 执行前核对实际隔离条件 | 边界核验 [F06](#f06) | 声明的隔离条件需在真实执行器再次确认。验证工作区、平台、策略版本、有效期与必需轴。证据过期或缺轴拒绝，使用真实后端单独做符合性测试。 | [`isolationGuard.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/sandbox/isolationGuard.ts) · [`shellTestCommandRunner.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/tool/verify/shellTestCommandRunner.ts) · [`isolationGuard.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/contract/isolationGuard.test.ts) |
| **R35** 展示有效安全策略 | 边界核验 [F06](#f06) | 允许操作与实际隔离能力可能不同。逐轴显示文件、命令、网络、审批和工作区约束及来源。未知显示未知，展示结果与同次决策一致。 | [`kernelCapabilityReader.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/bootstrap/kernelCapabilityReader.ts) · [`isolationGuard.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/sandbox/isolationGuard.ts) · [`isolationGuard.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/unit/isolationGuard.test.ts) |
| **R36** 保留执行证据的独立核验 | 保留并回归 [F11](#f11) | 内核有独立核验入口，勿把签名存在当成业务成功。导出后独立验证同一批记录。顺序、内容或签发主体不符时拒绝，业务结论独立展示。 | [`receiptAssembler.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/bootstrap/attestKernelReceipts/receiptAssembler.ts) · [`attestKernel.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/bootstrap/attestKernel.ts) · [`receiptIndependentVerify.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/contract/receiptIndependentVerify.test.ts) |
| **R37** 跨进程审计留存 | 关联验收 [F11](#f11) | 关闭时审计出口失败的影响取决于策略。定义必需留存、待确认、已确认及保留期。模拟落盘失败和跨进程恢复，未经确认不能发布强制成功。 | [`receiptAssembler.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/bootstrap/attestKernelReceipts/receiptAssembler.ts) · [`auditDelivery.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/contract/auditDelivery.test.ts) |
| **R38** 结果未知时先对账 | 关联验收 [F03](#f03) [F05](#f05) [F08](#f08) | 执行结果未知时可能被新任务误用。按原始操作身份追加对账结论。远端超时后重启，先查原结果，重复通知幂等，冲突拒绝。 | [`effectJournal.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/adapters/storage/effectJournal.ts) · [`workflowRunner.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/autonomy/workflowRunner.ts) · [`effectJournal.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/unit/effectJournal.test.ts) |
| **R39** 记录组织策略版本 | P1 待核对 | 审计需要还原当时生效的组织策略。把脱敏后的策略身份与来源关联快照。更新策略只影响明确边界后的决策，历史回放仍可解释。 | [`toolSafetySlice.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/config/slices/toolSafetySlice.ts) · [`configSnapshotComposer.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/composition/configSnapshotComposer.ts) · [`configConsumerCheck.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/contract/configConsumerCheck.test.ts) |

### 子任务、调度与扩展

| 需求 | 处理方式与关联项 | 关注点和验收动作 | 代码与相邻测试 |
| --- | --- | --- | --- |
| **R40** 子代理隔离状态可见 | P1 待核对 | 工作树隔离与命令权限不可混为一项。每个子任务列实际工作区、父基线、授权、隔离证据与预算所有者。只启用工作树时不能声称已限制网络。 | [`subagentOrchestrator.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/subagent/subagentOrchestrator.ts) · [`subagentIsolationWiring.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/unit/subagentIsolationWiring.test.ts) |
| **R41** 合并子任务后重新验收 | P1 待核对 | 单个子任务通过无法证明合并后的整体。合并前校验父版本，冲突交由宿主选择，合并后重建父计划。两个独立通过但组合失败的用例必须拦截。 | [`workflowIsolatedRun.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/autonomy/workflowIsolatedRun.ts) · [`workflowIsolation.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/autonomy/workflowIsolation.ts) · [`workflowIsolatedRun.coverage.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/coverage/wave7/autonomy/workflowIsolatedRun.coverage.test.ts) |
| **R42** 后台调度可恢复 | 关联验收 [F08](#f08) [F09](#f09) | 定义替换和人工成功会污染运行身份。版本化定义与运行记录分离，按槽位认领。三条复现反转，慢任务不妨碍快任务落盘。 | [`routineScheduler.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/automation/routineScheduler.ts) · [`routineScheduler.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/unit/routineScheduler.test.ts) |
| **R43** 远程工作区有完整生命周期 | P2 待核对 [F09](#f09) | 远程工作区断连后归属与释放可能不清晰。可查询租约、最后确认点、撤销与清理状态。旧持有者不得写回，重连后先确认已发生的动作。 | [`workerOrchestrator.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/worker/workerOrchestrator.ts) · [`workerRegistry.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/unit/workerRegistry.test.ts) |
| **R44** 逐项声明协议兼容范围 | P1 待核对 | 协议名相同不能说明可用操作完全一致。按方法列版本、支持级别和错误映射。按基线逐项运行合同，缺方法、取消失败或事件重复必须可见。 | [`conformance-baseline.json`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/defaults/conformance-baseline.json) · [`conformanceRun.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/scripts/conformanceRun.ts) · [`mcpProtocolMatrix.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/contract/mcpProtocolMatrix.test.ts) |
| **R45** 插件升级和恢复可管控 | P1 待核对 | 插件升级可能改变权限和持久化格式。安装前显示权限差异、宿主版本和数据迁移影响。失败保留可恢复状态，新增权限不沿用旧授权。 | [`pluginManager.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/plugin/pluginManager.ts) · [`pluginProfileStore.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/plugin/pluginProfileStore.ts) · [`pluginTrust.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/unit/pluginTrust.test.ts) |

### 评测与结果解释

| 需求 | 处理方式与关联项 | 关注点和验收动作 | 代码与相邻测试 |
| --- | --- | --- | --- |
| **R46** 建立同题配对基准 | 关联验收 [F12](#f12) | 首次配对与全重复统计容易混读。双轨报告分母，冻结 manifest。仅第一轮完整时显示局部结果并阻止完整验收。 | [`pairedEvaluation.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/scripts/eval/lib/pairedEvaluation.ts) · [`longTasksCompare.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/scripts/eval/longTasksCompare.ts) · [`pairedEvaluation.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/unit/pairedEvaluation.test.ts) |
| **R47** 补足真实工程样本 | 先做度量 [F12](#f12) | 控制样本不足以代表真实工程任务。从合法公开样本和自有脱敏回归题分层取题，独立重放补丁。缺环境、超时、失败与无解分开统计。 | [`LongTaskContainerVerifier.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/scripts/eval/lib/LongTaskContainerVerifier.ts) · [`paired-controls.json`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/scripts/eval/fixtures/paired-controls.json) · [`longTaskAgentRunner.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/unit/longTaskAgentRunner.test.ts) |
| **R48** 区分项目质量与用户任务效果 | 关联验收 [F07](#f07) [F12](#f12) [G01](#g01) | 内部奖励和仓库覆盖率不等于用户任务完成。工程质量、独立任务通过率、自报错误率分屏列出。任何缺项不可当成 100%。 | [`pairedEvaluation.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/scripts/eval/lib/pairedEvaluation.ts) · [`model-bench.yml`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/.github/workflows/model-bench.yml) · [`pairedEvaluation.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/unit/pairedEvaluation.test.ts) |
| **R49** 一页解释失败与下一步 | P2 待核对 [F01](#f01) [F02](#f02) [F05](#f05) [F11](#f11) | 用户需要从失败原因直接找到可执行的动作。每个原因提供触发位置、证据范围、阻塞程度、可安全重试性。用 F01、F02、F05 三例核对提示。 | [`deliveryReport.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/bootstrap/deliveryReport.ts) · [`longHorizonProtocol.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/src/kernel/autonomy/longHorizonProtocol.ts) · [`deliveryReport.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/unit/deliveryReport.test.ts) |
| **R50** 结论标注证据和限制 | 保留并回归 [F12](#f12) [G01](#g01) | 功能存在、实测有效、优于其他项目是不同主张。每份结论附提交、环境、命令、退出码、对照范围和未知项。缺直接对照数据就不发布胜负。 | [`pairedEvaluation.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/scripts/eval/lib/pairedEvaluation.ts) · [`longTasksCompare.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/scripts/eval/longTasksCompare.ts) · [`pairedEvaluation.test.ts`](https://github.com/mylong227/attestkern-kernel/blob/b402a482dfcce0ab53dfbf3667b8cefca18a58aa/tests/unit/pairedEvaluation.test.ts) |

## HANDOFF

### 一项任务从开始到关闭

| 阶段 | 输出 | 什么时候不能进入下一步 |
| --- | --- | --- |
| 确认 | 记录当前提交、旧实现行为、最小复现或反证、影响入口 | 只有猜测却把它写成已确认故障 |
| 修改 | 一项行为、相应负例与正例、受影响的契约和迁移说明 | 出现无关重构、依赖与锁文件变更，或跳过原有断言 |
| 编码 CR | 复核完整差异和实际调用链，按本卡验收编号逐条留证 | 复核者只能看到实现者给的成功截图，无法独立重现或核对 |
| 返修 | 记录问题、改动原因、对应新用例，复跑原场景和保护性负例 | 复核发现遗留阻塞或同类入口没有检查 |
| 验收 | 保存提交、测试命令及退出码、关键结果、需求状态、已知限制 | 只有命令成功，业务声明仍缺少证据 |
| 发布 | 在选定版本的干净源码树执行原始整链，保留日志尾部 | G01 未通过或拟启用的严格交付路径仍存在错误放行 |

### 单项工作记录模板

复制以下模板到任务或变更说明中。提交与用例按实际结果填写。卡片编号及其验收编号保持不变。未实施或尚未验证的部分写明具体缺口。

```text
任务编号及关联需求
当前状态（待核实 / 待处理 / 进行中 / 待复核 / 待验收 / 已验收 / 已排除 / 暂缓）
执行人、复核人和日期
修复前提交、操作系统、Node 与 npm 路径和版本
触发输入、实际观察、应有结果、证据文件
根因及受影响的扩展、宿主或内部入口
最小变更、涉及文件、复用的已有机制、回退方式
验收编号逐项记录，填写输入、预期、实测、命令和退出码
独立 CR 发现、返修提交与复验结果
契约、配置、迁移与文档变化
修复后提交、整链验证归属、剩余问题与下一步
```

### 可直接交给下一位开发者的第一项任务

> 处理 F01。先读本卡和 R07、R09、R13、R14、R20、R49。基于现有 SDK 合同测试复现 mixed 与 mixedReport，保留有文件行号的正例和仅验证部分路径的反例。先保证不可证明的写入不会得到完整审查结论，再接入可以被核对的扩展路径。不要改审批与网络权限，不降低覆盖率门槛。完成后按 F01 的每个验收编号提供代码位置、修复前后结果、实际命令、退出码与未确认项。复核时从独立的文件前后状态确认预期，不能用被测跟踪器生成自己的期望值。

## RELEASE

### 基线收据与后续终验

Windows，PowerShell 7.7.0，Node v24.22.1 位于 `C:\nvm4w\nodejs\node.exe`，npm 11.19.1 位于 `C:\nvm4w\nodejs\npm.cmd`，Vitest 5.1.2。以下为基线源码树的历史结果。新改动需要自己的验证记录。

| 既有命令 | 退出码 | 边界 |
| --- | --- | --- |
| npm.cmd run verify | 1 | 1129 个文件通过，8311 个测试通过，3 个跳过。覆盖率步骤失败，后续两步未在该次整链中运行 |
| npm.cmd run stress | 0 | 单独执行，9 个文件、24 个测试通过 |
| npm.cmd run verify:surface | 0 | 单独执行，含脚本类型、API、展示、配置、模块和静态检查 |
| 五个定向程序的 node --check 与 node 执行 | 各 0 | 共 23 组观测，未见单独 error 项。观察程序成功运行仅表示记录到了行为 |

原有跳过项分别在 [longHorizonProtocol.coverage.test.ts](../tests/coverage/core/longHorizonProtocol.coverage.test.ts)、[readFileToolContract.test.ts](../tests/unit/readFileToolContract.test.ts) 和 [nativeKernel.coverage.test.ts](../tests/coverage/core/nativeKernel.coverage.test.ts)。未核实原因前不计为通过。

### 最终检查顺序

1. 在原工程核对实际工具和源码版本。确认依赖安装记录一致。若出现环境问题，先保留锁文件、安装来源和构建配置，定位后再决定如何处理。
2. 按卡片跑定向命令并核对关键断言。行为涉及对外合同、配置或模块关系时，分别补 `npm.cmd run api:check`、`npm.cmd run config:consumer:check` 或 `npm.cmd run arch:check` 等必要检查。外部脚本依赖 dist，需先用对应提交的原生构建结果，防止测试到旧构建。
3. 拟发布版本在干净源码树执行以下命令。保存实际整链退出码、覆盖率摘要与日志结尾，和本手册基线分开记录。无须对每张卡都跑全量测试。

```powershell
git status --short --branch
git rev-parse HEAD 'HEAD^{tree}'
(Get-Command node,npm.cmd).Source
node --version
npm.cmd --version
npm.cmd run verify
$LASTEXITCODE
```

原生链条见 [package.json](../package.json)。按顺序包括 verify:types、verify:static、build、conformance:run、mutation:gate、coverage、stress、verify:surface。禁止通过替换子命令或调整门槛消除阻塞。

### 复核范围

本手册继承本次代码审查、受控实验与既有需求编号，主要用于后续实施。外部项目的设计仅作参考，不能替代本仓合同和真实对照实验。没有运行产品横向基准，没有验证生产外部依赖、所有自定义后端或真实操作系统沙箱。需用实际结果才能确定的性能与用户体验问题，保留在 R 项中单独验收。
