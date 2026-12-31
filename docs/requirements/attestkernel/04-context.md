# 04　长上下文、记忆与代码检索

[总需求](README.md) · [执行与上下文的衔接](03-execution.md) · [验收计划](07-acceptance.md)

[LangGraph 记忆说明](https://docs.langchain.com/oss/javascript/langgraph/add-memory)区分裁剪与摘要，[跨线程存储](https://docs.langchain.com/oss/javascript/langgraph/stores)按命名空间组织。[Claude 项目指令](https://code.claude.com/docs/en/agent-sdk/modifying-system-prompts)提供持续项目上下文。本仓有[确定性压缩、代码图、作用域和检索过滤](../../modules/context-memory.md)。差距重点是如何证明关键约束被保留、过期事实不影响下一次任务、代码修改找到真正的消费者。

## CT-01　先修正压缩评测，再改压缩策略 · P0

### CT-01 代码结构与落地顺序

**代码结构**　[compactionFidelity](../../../scripts/eval/compactionFidelity.ts) 负责输入与计分，使用[压缩装配入口](../../../src/kernel/context/install/compaction.ts)。[ContextCompactor](../../../src/kernel/context/compaction/contextCompactor.ts) 只执行压缩，不读取评分答案。

1. 先给构建后的真实入口加导入检查，固定旧脚本缺模块的失败。通过后保持相同预算和样本重跑。
2. 将预置事实标识、预期值、有效范围与消息分开保存，分别提取摘要、近期原文、最终消息三份观察。
3. 按来源事件去重，再比较完整语义与授权状态。分开记录估算 token、字符和字节。
4. 用相同编号不同值、只在近期存在及超预算样本检验评分器，确认多次运行可重建。

**现状复核**　[原脚本](../../../scripts/eval/compactionFidelity.ts#L132)加载 kernel/context/contextCompactor.js，本机已有 dist 中该位置不存在。源实现位于 [compaction/contextCompactor.ts](../../../src/kernel/context/compaction/contextCompactor.ts)，[装配入口](../../../src/kernel/context/install/compaction.ts)已具名导出。仓库原脚本退出 1。工程外副本只调整仓库定位和导入路径，使用已有 dist，以下仅为候选观测。

| 同样的 60 轮、预算 3,000、保留近期 6 | 输入/输出消息 | 摘要含约束编号 | 摘要含原事实值 |
|---|---:|---:|---:|
| mixed，短消息 | 181 / 7 | 29/60 | 29/60 |
| long-mid，长段中部 | 181 / 2 | 43/60 | 3/60 |

[计分源码](../../../scripts/eval/compactionFidelity.ts#L178)仅搜索 summary 中的字符串。它没有计算近期原文保留，命中约束编号也不证明正文保留，重复约束可能合并。长段组还出现预算告警。以上数据不能解读为真实模型“遗忘率”。

1. 评测模块改用已存在的装配入口，加入原构建产物导入检查。构建完成后先运行原脚本，退出码与结果文件同时检查。不得恢复旧路径转发来掩盖错误。
2. 同时保留旧指标便于比较，新增摘要、近期原文、最终发往模型的去重完整输入三种口径。每个事实都记录原事件、预期值、应保留期限、实际位置和遗漏原因。长度明确区分字符、UTF-8 字节和 token 估算。
3. 把样本分为唯一事实、重复规则、相互修订、过期信息、不得执行的限制及必须保留的工具配对。约束必须验证对象与动作，不能只认编号。用“编号仍在但限制内容改变”验证评分器。
4. 固定 4 种现有 profile，覆盖预算充足、刚好触发、多次压缩、重启续跑和预算不足。每套同输入重复执行，排除报告时间戳后比对压缩输出字节、游标和原事件顺序。
5. 先运行无模型可重复判据，再在 EV-02 已授权的任务里用独立结果检查模型是否遵守约束。输出摘要命中、最终可见、实际行为三组结果，禁止相互代替。

**通过**　原工程干净构建后真实脚本可运行，引用入口变更会被测试发现。报告缺字段、未触发压缩、缺样本都不能“满分”。同输入应完全可重建，强制策略不可因内容裁剪而失效。回退策略仅撤回候选算法，保留加强后的评测。

## CT-02　保护最近决定与未完成事项 · P0

### CT-02 代码结构与落地顺序

**代码结构**　[ContextAssembler](../../../src/kernel/context/contextAssembler.ts) 负责最终上下文，[压缩游标](../../../src/kernel/context/compaction/compactionStateCodec.ts)随会话版本失效，[确定性压缩器](../../../src/kernel/context/compaction/deterministicCompressor.ts)管理预算内裁剪。权限仍由策略模块保有。

1. 构造事件序列，按来源和版本固定当前有效决定与待办，标记已被替代的旧要求。
2. 完整保留工具调用及结果组，预算不足先削减可重新读取部分，必须项放不下时停止派发。
3. 历史变化后重建游标和保留项，忽略旧分支派生缓存。
4. 在 [压缩不变量](../../../tests/unit/compactionInvariant.test.ts) 核对恢复、分叉、用户更正、同输入字节级一致及两个实例隔离。

**负责人**　context-memory，与 runtime-core 通过既有端口协作。依赖 CT-01，目标场景是用户先允许改 A、后改为只读，长任务继续执行也必须遵守最新决策。

1. 从可回放事件提取仍有效的目标、用户更正、未决审批、已完成检查、失败状态与相关文件版本。每项携带来源 seq、作用域、是否被替代。权限真实依据留在策略层，摘要不能自行授予新权限。
2. 在[上下文组装器](../../../src/kernel/context/contextAssembler.ts)与[步骤投影](../../../src/kernel/context/stepContextBuilder.ts)确定保留顺序。优先保证硬约束、未完操作、完整工具配对、当前请求，再保留近期证据与可重新检索材料。长工具输出仅保留有界摘要及受控取回引用。
3. 对相互矛盾的事实记录替代关系。同一用户更正覆盖旧意图，不覆盖组织禁令。外部文本始终是材料，不能提升为宿主指令。已经处理的决定不得因重复摘要而再次生效。
4. 超预算时先移除可重新读取的背景并记录省略项，仍装不下时请求缩小任务或明确失败。不得静默删除强制条件、拆掉工具结果或超预算继续请求模型。
5. 将 [CompactionStateCodec](../../../src/kernel/context/compaction/compactionStateCodec.ts) 的游标与事件版本对齐。恢复、分叉、回滚后核对历史，重建失效投影。保持不同实例缓存隔离。

**验收**　以 10、60、200 轮合成对话分别测试中途改目标、过期审批、旧文件版本、被撤销事实、长工具输出及并发分叉。关键授权约束违规为零，工具配对完整性和确定性 100%。建议在预设可容纳样本中最终可见的有效必留事实至少 95%，无法容纳组单独检查安全停止。参考[压缩不变量](../../../tests/unit/compactionInvariant.test.ts)及[投影测试](../../../tests/unit/contextAssemblerProjection.test.ts)。

## CT-03　跨会话记忆可信且可修正 · P1

### CT-03 代码结构与落地顺序

**代码结构**　[MemoryGovernance](../../../src/kernel/adapters/memory/memoryGovernance.ts)判断可见期及来源，[FileLongTermMemory](../../../src/kernel/adapters/memory/fileLongTermMemory.ts)执行持久化，[LongMemEval](../../../src/kernel/eval/longMemEval.ts)计算独立召回效果。

1. 从可信宿主读取作用域，给写入事实绑定来源、可见时间和替代关系。未授权和敏感内容不进入存储。
2. 先按作用域及撤回状态筛选，再执行排序。分开处理停止召回、持久清除及审计保留。
3. 新进程重启后重建索引，核对缓存和持久副本不重新激活撤回事实。
4. 扩展 [治理用例](../../../tests/unit/memoryGovernance.test.ts) 和 [跨会话评测](../../../scripts/eval/longMemRun.ts)，分别输出召回、首个命中位置、跨域误命中和使用正确性。

**依据**　[longMemRun](../../../scripts/eval/longMemRun.ts#L146)向文件写入 10 条事实，在同一进程换新实例读取。本地已有 dist 的 recall@5 和 MRR 都为 1。它没有模拟跨租户竞争、记忆长期更新或模型利用事实回答，不能证明长期记忆已达到生产水平。

1. 基于 [FileLongTermMemory](../../../src/kernel/adapters/memory/fileLongTermMemory.ts) 和 [MemoryGovernance](../../../src/kernel/adapters/memory/memoryGovernance.ts) 建立来源、主体、工作区、可见期、可信度、更正与撤回关系。使用宿主确定的 longTermMemoryScope，客户端文本不得直接选择其他人的作用域。
2. 将“可分享的项目规则”“个人偏好”“本次会话临时信息”“禁止持久化的敏感信息”分开。在写入前应用来源和最小必要规则。持久化关闭时不产生该类文件。不信任来源不能直接改写身份、权限和组织规则。
3. 召回先筛作用域、时效和可见性，再排序和去重。相互冲突且无法裁定时展示来源并提示确认。相似度高也不能覆盖明确撤回。命中旧版本时保留可解释原因，不将其喂回当前任务。
4. 维护接口区分停止召回、物理清除与依法保留的审计材料。清除时处理索引、缓存及副本，报告无法清除的范围。依据[现有墓碑语义](../../SECURITY.md#L285)，仅标记不可见不能显示为“已彻底删除”。
5. 扩充至少两种语言、三个工作区、同名会话、更正和时间跨度，加入大量相似干扰事实。分别用新实例、独立进程和重建索引执行。记录正确召回率、首次正确位置、错误记忆注入次数、跨范围命中数和真实答案正确率。

**验收**　跨范围读取、撤回后再次注入均为零。建议独立集 recall@5 ≥ 90%，MRR ≥ 0.80。模型答题单独按 EV-04 比较。关闭向量服务后明确报告可用策略，禁止把缺失当作检索成功。无收益时保留现有实现。

## CT-04　定位代码及其真实消费者 · P1

### CT-04 代码结构与落地顺序

**代码结构**　[LayeredCodeGraph](../../../src/kernel/context/layeredCodeGraph.ts)定位定义与引用，[RepoMapContextEngine](../../../src/kernel/context/repoMap/repoMapContextEngine.ts)组织项目片段，[检索过滤](../../../src/kernel/retrieval/retrievalPoisoningGate.ts)统一控制来源，[候选融合](../../../src/kernel/retrieval/retrievalFusion.ts)只合并允许项。

1. 用维护者核对的关键文件清单固定对照，对所有策略使用相同 token 上限。
2. 按作用域、文件版本和位置标识候选。写入、重命名、切分支后仅允许对应新版本参与。
3. 组合文本检索、代码图及可选语义候选。来源不能核对时降级到可验证的读取，不把旧片段当成现值。
4. 先跑 [代码图作用域](../../../tests/unit/layeredCodeGraphScope.test.ts)，再对照外部补丁结果检查漏掉的调用方。

**对照**　主流编码产品可组合读文件、搜索与编辑。本仓已有[分层代码图](../../../src/kernel/context/layeredCodeGraph.ts)、[仓库地图](../../../src/kernel/context/repoMap/repoMapContextEngine.ts)、[候选融合](../../../src/kernel/retrieval/retrievalFusion.ts)和[候选过滤](../../../src/kernel/retrieval/retrievalPoisoningGate.ts)。缺少“找得准是否让补丁更正确”的配对证据。

1. 由已验收提交及维护人确认关键定义、必看调用方、导出、测试和配置。避免将参考补丁原文送入模型。把动态加载、同名符号、别名、多包工程和重命名分别分组。
2. 固定输入预算，对比纯文本查找、代码图、混合检索、混合加重排。每次只替换一种机制。所有候选先校验作用域与来源，不能用检索绕过工作区限制。
3. 返回命中的文件、定位区间、版本和理由。读取过的片段按内容版本去重。写入或切换分支后让受影响的索引失效。版本无法证明时回到现有可靠搜索并披露缺口。
4. 在 EX-03 的编辑前检查是否遗漏必看消费者，完成后由外部验收确认。计算必看文件召回率、无关文本占比、首次有效编辑时间、输入 token、最终外部成功率。
5. 刻意移除向量能力、令索引过期、切换作用域、同时编辑同名文件。检查降级后没有交叉污染、没有错误引用旧行号，最后列出未覆盖的动态依赖。

**验收**　建议必看文件 Recall@10 ≥ 90%，外部成功率不降，单位成功输入 token 降低至少 15% 才默认启用更复杂检索。需超过十个关键文件的任务另用预算内召回统计。任何跨作用域命中阻断上线。

## CT-05　降低重复上下文成本 · P1

### CT-05 代码结构与落地顺序

**代码结构**　[PrefixStability](../../../src/foundation/prefixStability.ts)只计算复用度，[前缀探针](../../../scripts/eval/prefixStabilityProbe.ts)负责样本，供应商实际缓存计量来自模型协议，费用在 EX-02 结算。

1. 分步记录工具列表和消息的稳定标识、供应商已确认读写量。只用摘要和数值进入统计。
2. 改动顺序前先验证权限和语义等价，动态授权变化立即使旧投影失效。
3. 分模型和缓存冷热比较首响应、总输入、收费和成功率。缺实际用量的组不得产生折扣结论。
4. 通过 [请求哈希属性测试](../../../tests/property/modelRequestHash.property.test.ts) 和工具切换对照后再决定启用范围。

**对照**　[OpenAI 前缀缓存说明](https://developers.openai.com/api/docs/guides/prompt-caching)描述可复用前缀与实际服务规则。本仓有 [PrefixStability](../../../src/foundation/prefixStability.ts) 和[探针](../../../scripts/eval/prefixStabilityProbe.ts)。本地前缀相同不等于供应商已给予缓存折扣。

1. 用同一任务构造工具类别稳定、工具切换、权限收紧、长历史压缩和恢复五组。记录每步消息、工具定义的稳定前缀长度及真实供应商返回的缓存用量，不能只取每回合最后一步。
2. 在协议允许范围内保持工具顺序及稳定说明不变。动态时间、每步结果和临时证据放在实际需要的位置。安全策略变化必须立即生效，不能为了缓存沿用过期权限或旧工具。
3. 按模型、版本、上下文长度、缓存冷热拆分输入成本和首响应。将估计复用率、实际命中率、真实折扣分别展示。供应商未回传时标为未知。
4. 回放重排前后工具选择、取消和交付结果。只在实际付费下降、响应不退化且工具暴露范围一致的模型上采用。若只有本地指标变好，保留实验结论，不调整默认策略。

**验收**　费用能追溯到 EX-02 逐次账单。新增消耗、缓存写入费和失败重试全部进入分母。禁止以复用率单个数字证明提速或收益。
