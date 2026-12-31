# 03　模型接入、编程工具与多任务交付

[总需求](README.md) · [单入口合同](01-single-entry.md) · [质量口径](02-evaluation.md)

本章目标是让使用者提交一个工程任务，在同一个 AttestKernel 上看到进度、知道改了什么、判断能否交付。验收必须区分“有实现”“协议能够互通”和“接真实模型效果稳定”。未跑的厂商、平台及外部产品都标为待测。

## EX-01　跨模型语义一致 · P0

### EX-01 代码结构与落地顺序

**代码结构**　[适配器注册](../../../src/kernel/adapters/model/modelAccessContribution.ts)和各自编解码器负责协议，[ModelTransportStack](../../../src/kernel/adapters/model/modelTransportStack.ts)负责共性传输，[能力读取器](../../../src/kernel/bootstrap/kernelCapabilityReader.ts)只投影已知状态。核心不识别厂商名称。

1. 用现有 [ModelPort](../../../src/contracts/ports/model/model.ts) 定义相同业务输入及期望字段，先写逐协议的正常和中断样本。
2. 经真实编解码器接入模拟传输，比较完成原因、工具参数、序号、增量文本及用量。仅改对应协议转换。
3. 由评测侧登记能力证据、版本和有效范围。已配置、已测试、已连通各自独立，读取能力不触发探测。
4. 在 [流完整性用例](../../../tests/unit/modelStreamIntegrity.test.ts) 覆盖截断和迟到分片，真实服务验证另计。

**对照与证据**　[OpenAI Agents SDK 模型提供方](https://openai.github.io/openai-agents-js/guides/models/)支持替换模型提供方，[测试指南](https://openai.github.io/openai-agents-js/guides/testing/)建议保留真实适配器并替换网络边界。本仓[适配器贡献](../../../src/kernel/adapters/model/modelAccessContribution.ts)已覆盖 OpenAI 兼容、Responses、Anthropic、Gemini、llama.cpp，已有[协议和用量测试](../../modules/model-access.md)。缺少的是把模型版本、真实能力、失败行为和工程效果放到同一张可复核表。

**步骤**　模型访问模块负责，依赖 EV-02 的版本记录与 SDK-02 的输入。

1. 以协议、端点类型、提供商、模型版本为联合标识，分列文字、流式、工具调用、多工具、结构化输出、图像、缓存读写、计费、取消、最大上下文。每格区分已声明、受控测试通过、真实验证通过、不支持、未知及验证日期。不可把同协议所有模型都标为支持。
2. 复用 [ModelPort](../../../src/contracts/ports/model/model.ts) 及现有各协议编解码器。给同一业务用例准备各协议合法的响应片段，比较归一后的文本、工具参数、调用编号、终止原因和用量。允许厂商特有字段按所属协议保留。
3. 在传输边界覆盖分块参数、流中断、重复结束、缺用量、取消和部分工具调用。尚未组成完整请求的工具不得执行。无法判断上游结果时保留不确定状态，不能拼出不存在的工具结果。
4. 内核按任务检查所需能力。缺失强制能力时说明所选模型、缺哪项和可选修复方式。只有宿主允许且替代模型满足同一数据与费用政策时才能改路由。capabilities 读取最近证据，不能隐式触发付费探测。
5. 在有真实授权的发布验收中，对每个拟支持版本运行简短问答、只读查询、一次工具返回、取消、用量对账，再抽取相同 EV-02 编程题。真实和模拟结果分栏。

**验收**　必需语义测试全部通过。替换已验证模型只改一个输入值，业务逻辑不改。每个支持声明都能查到版本和验证结果。超越目标为跨至少三个模型系列复现任务质量，第三模型不可用时只报告已测范围。

## EX-02　可预测的路由、费用与取消 · P0

### EX-02 代码结构与落地顺序

**代码结构**　[ModelRouter](../../../src/kernel/adapters/model/modelRouter.ts)选路，[BudgetedModel](../../../src/kernel/adapters/model/budgetedModel.ts)包裹每次调用，[CostBudget](../../../src/kernel/adapters/model/costBudget.ts)持有额度。重试与计费顺序由已有传输栈确定。

1. 固定单次成功、已付费失败、未派发拒绝和备选超额四种费用轨迹，记录尝试标识和价表版本。
2. 在同一预算实例完成预占与结算。校验未通过时不得发出请求，迟到回调不能再次扣费。
3. 逐层向结果传递已知、估计和未知读数，父任务汇总子任务时按实际尝试去重。
4. 用 [重试用量](../../../tests/unit/retryUsageMerge.test.ts) 及并发请求验证余额、取消后零新增派发和熔断分类。

**对照与证据**　[Claude 成本跟踪](https://code.claude.com/docs/en/agent-sdk/cost-tracking)提供按模型及累计费用信息。本项目已有 [ModelRouter](../../../src/kernel/adapters/model/modelRouter.ts)、[传输栈](../../../src/kernel/adapters/model/modelTransportStack.ts)、[BudgetedModel](../../../src/kernel/adapters/model/budgetedModel.ts) 和 [CostBudget](../../../src/kernel/adapters/model/costBudget.ts)。需要让接入者在不懂内部层次的情况下解释为什么切换、花了多少、哪些费用仍未知。

1. 模型访问模块先把每次尝试关联到任务、回合、步骤、模型、价格版本、路由理由、结束原因。区分请求未发、已发未收齐、已完成、费用待核。只保存脱敏标识。
2. 复用原预占与结算。路由前按数据区域、能力、授权、剩余额度过滤，再在允许集合内按策略选择。校验失败不得发出请求，预算不足不能污染供应商熔断统计。
3. 控制同一步的重试与备选总次数，传递同一个取消信号和剩余期限。用户取消后停止派发。已有可见输出时记录切换边界，不把两家结果拼成同一份可执行参数。
4. 在结果 usage 里按模型汇总输入、输出、缓存、重试、子任务、已核费用、估算费用及未知部分。一次尝试只能结算一次。缺价格、缺实测用量或计费单位冲突必须可见。
5. 用固定价表和受控传输分别验证成功、断流转备选、并发预占、取消与回调迟到。提供商回单可用时抽样对账，列出估算误差，不让后续重试吞掉前一次已消耗费用。

**验收示例**　预算 1.00，第一次已核消耗 0.30，备选预占需 0.80 时不得发起。若只需 0.50 且实际消耗 0.40，总额应为 0.70。并发两个请求不得同时花掉同一余额。用 [重试用量](../../../tests/unit/retryUsageMerge.test.ts) 与 [断流集成](../../../tests/integration/batchDeliveryRecovery.test.ts) 回归。超越以同等成功率下单位成功成本降低为准。

## EX-03　从任务到可验收补丁 · P0

### EX-03 代码结构与落地顺序

**代码结构**　[步骤上下文](../../../src/kernel/context/stepContextBuilder.ts)提供约束和候选文件，[StepToolExecutor](../../../src/kernel/core/stepToolExecutor.ts)与[工具批次](../../../src/kernel/core/loop/toolBatch.ts)保持顺序及配对，[写后检查](../../../src/kernel/composition/tools/writeChecks.ts)回传实际检查结果。

1. 以基准文件身份和任务允许范围生成只读影响清单，未确认项保留为待查。
2. 工具执行前重新核对身份与权限，记录本次真实写集和版本。冲突时停止该写入，保留用户内容。
3. 由改动清单匹配验证计划，修正后只使相关证据失效。重复失败交回原有重试与停止判据。
4. 回放多文件任务，对比工具配对、实际补丁和独立工程验收。版本错位时不得标为完成。

**对照与证据**　[Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/overview)集成读取、编辑、命令和上下文循环。[Codex CLI](https://developers.openai.com/codex/cli/features/)提供开发及审查入口。本项目已有 [StepRunner](../../../src/kernel/core/stepRunner.ts)、[StepToolExecutor](../../../src/kernel/core/stepToolExecutor.ts)、[工具装配](../../../src/kernel/composition/tools/builtinTools.ts)和[写后检查](../../../src/kernel/composition/tools/writeChecks.ts)。EV-01 暴露跨文件交付风险，根因要从新轨迹确认。

1. 任务开始记录用户要求、不可改范围、已有工作区改动、验收命令与完成条件。对只读问题禁止为了验证自动修改工程。对写任务先定位最近维护模块及真实消费者。
2. 只在跨文件、模块拆分等需要时，结合代码图、符号搜索与项目清单列出“定义、调用方、测试、包导出、构建产物”受影响集合。对图过期或动态引用给出不确定项，回到实际文件复核。
3. 编辑前比对读取版本，检测用户并发修改。提交最小补丁，记录前后内容摘要和文件归属。保留工作区原改动，不自动清空或全量格式化。发生冲突时重新读取并重新规划。
4. 先执行获授权的最小模块验证，失败时保留命令、工作目录、退出码、依赖环境以及首个可行动错误。只有确认新证据才允许再次修复。重复同因失败或预算耗尽时停止并说明剩余问题。
5. 汇总修改清单、未验范围、验证和审查证据，交给已有交付判据。允许模型生成自然语言总结，机器结论与摘要冲突时以可复核状态为准。
6. 依次跑 EV-01 五题、跨包转发变体、用户已有修改的反例和未公开题。追踪每题选错工具、参数无效、重复读取、无效编辑与首次有效修改耗时。

**验收**　受控任务中不得改范围外文件，半截工具请求不得执行，异常路径仍有可回放的调用结果。工程验收未通过时不返回可交付。对照组按 EV-04 判定。若代码图开销超过收益，只保留已证实有效的场景。

## EX-04　验证、审查与修复循环 · P0

### EX-04 代码结构与落地顺序

**代码结构**　[VerificationPlanRunner.execute](../../../src/kernel/composition/verificationPlanRunner.ts)执行检查，[ReviewPort](../../../src/contracts/ports/tool/review/reviewPort.ts)隔离审查，[WorkflowCompletion](../../../src/foundation/workflowCompletion.ts)汇总结果。上下文只接收脱敏后的失败反馈。

1. 先冻结计划、覆盖集合和检查前版本，授权后登记预占，再交实际执行器。
2. 按尝试编号从可信 reporter 获取结果。无计数、未知退出、未完成或超过截止时间时保留未确认原因。
3. 组合审查范围和检查后版本，冲突则作废相关结果。曾派发但失去回执时走对账。
4. 用 [验证生命周期](../../../tests/unit/verificationLifecycle.test.ts) 检查重复执行、过期版本、取消与已核预算。

**责任**　运行时负责执行，组合层负责投影，宿主负责授权及真实测试结果来源。依赖 EX-03、EV-03。[现有交付说明](../../OPERATIONS.md#L132)已覆盖验证预占、独立计数、审查范围与版本失效，重点补默认接入和可解释性。

1. 从真实改动路径生成计划。包含检查标识、工作目录、命令标识、覆盖集合、是否必需及资源预算。无可靠命令时输出缺口，不运行模型任意生成的命令。
2. SDK 用户只选择验证要求或接入已有 CI 回调，内核负责预占、授权、执行、等待、取消、结算。复用现有验证端口和 reporter，缺少可信结果来源时明确指出，禁止只解析 stdout 的“通过”字样。
3. 绑定检查到本次尝试及当前版本。对照执行结束状态、退出码、实际测试数、失败数、取消数与完整性。退出 0 但发现零测试、漏跑必需项、计数源失联时，结果为未确认。
4. 审查读取实际补丁及受影响入口。结果带范围和严重度，过滤、截断、模型仍在发工具请求或结束原因不成立时拒绝完整审查。独立上下文与不同模型分开记录。
5. 审查后的任何修补先作废受影响的旧证明，在剩余额度内重跑对应检查及审查。预占无回执时先 reconcile。宿主重启也不能重复执行同一未确认动作。
6. 宿主展示“改了哪些文件、验证了哪些版本、还缺什么、下一步可做什么”。将工程自检与真实外部用户验收分别保留。

**验收**　扩展[计划执行测试](../../../tests/contract/verificationPlanExecution.test.ts)、[计数源测试](../../../tests/contract/verificationReporter.test.ts)、[回合证据测试](../../../tests/unit/turnVerificationEvidence.test.ts)。至少覆盖未授权、目录改变、零用例、报告失联、额外任务失败、审查后重写、跨进程重启。所有不完整结论均不得授权发布。

## EX-05　多 Agent 协作只在有收益时启用 · P1

### EX-05 代码结构与落地顺序

**代码结构**　[SubagentOrchestrator.runAll](../../../src/kernel/subagent/subagentOrchestrator.ts)负责分派，[子任务结果](../../../src/contracts/ports/subagent/subagentResult.ts)负责交接，[VerificationPlanRunner.integrate](../../../src/kernel/composition/verificationPlanRunner.ts)负责父级整合。

1. 按任务归属、实际写集、依赖、预算和并发额度划分可执行批次；无法证明独立的操作必须排序。
2. 子级只接收收窄后的权限、上下文和取消信号。退出时交付变更身份、凭证、费用和未决项。
3. 父级核验工作树版本和资源释放，整合后重新运行父级验收。已合入但未确认不得重复提交。
4. 先跑 [子任务失败](../../../tests/unit/subagentOrchestratorFailure.test.ts) 与 [父级整合](../../../tests/unit/parentIntegration.test.ts)，再按 EV-04 与单任务比较。

**对照与证据**　[OpenAI Agents SDK](https://openai.github.io/openai-agents-js/guides/agents/)区分主代理调用专家和转交控制权。本项目 [SubagentOrchestrator](../../../src/kernel/subagent/subagentOrchestrator.ts) 已有限深度、并发及子任务跟踪，[父级整合测试](../../../tests/unit/parentIntegration.test.ts)覆盖部分交接。未证明更多子任务能降低总交付成本。

1. 扩展模块将任务分成只读分析、独立写集、需要排序的共享写集、最终整合。默认单任务。只有宿主允许、预算充足且确有独立工作时才分派。
2. 给每个子任务绑定目标、允许资源、截止时间、费用份额、前置版本和返回材料。子任务的权限只能收窄，不能继承父级所有凭据或决定自己的授权。任务所有者和执行者分别记录。
3. 多个只读任务可并行。写集重叠、身份不明、共享全局状态时串行或用独立工作树。禁止同一路径两个任务同时提交。取消统一传递，收尾等到可确认的停止状态。
4. 子级返回补丁、版本、验证、未决事项及费用。合入父任务前重新检查父版本、写集和子级资源释放。附件先移交并核对，再回收临时工作树。父级必须验证合并后的最终版本。
5. 在同模型和总预算下比较单代理、主代理委派两种方案。控制权转交只有真实宿主需要时再立项。分别统计排队、重复读取、冲突、返工、总费用和父级成功率。

**验收**　覆盖两个子任务同时改同一文件、父级取消、子任务超时、移交中断、费用超限和合入失败。不得丢失结果、重复合入、超权或误交付。建议仅对质量不降、p95 下降至少 15% 且单位成本不升的任务类型开放默认并行。未达标时保持显式选择。
