# 2026-11 预研 L：R13 升级方案（外部前沿对照 + 预算/测量深度轮裁决）

> 依据 [RESEARCH-2026-11K.md](RESEARCH-2026-11K.md) §7.3 的前向候选 + 2026-11-17 外部前沿
> 调研（18 次检索 + 5 次一手规范/文档抓取，覆盖 Anthropic/OpenAI/LangChain/Letta/Google
> DeepMind/MCP/A2A/AG-UI/Inngest/Temporal/METR/AgentDojo 等 40+ 来源）。每条方向都按
> 「证据 → 设计 → 验收 → 风险」写；没有测量口径的想法不进入实施（§11.3 纪律延续）。

## 0. 一页结论

| # | 方向 | 内部证据 | 外部对照 | 本轮裁决 |
| ---- | ---- | ---- | ---- | ---- |
| 1 | 统一工具结果预算**读数**（C4 后半） | RESEARCH-J §4.2-4：spill/trim/snip 三处决策口径互不相通，无回合级观测 | Anthropic Context Editing 的 trigger/keep/clear_at_least/exclude_tools 四组合子与本仓 `SpillerOptions`/`ContextShaperOptions` 一一同构——**机制已齐，缺统一台账** | **M94 做**：回合级预算读数台账 + 哨兵分区（照 M64 `ContextCacheReadout` 模式） |
| 2 | tail 侧整形收口 | K §6.2 根因实锤：`compose.over_budget` 只记不治，最近消息本身超预算时摘要救不回 | deepagents「原始历史不可变，压缩只改发送视图」+ trimming/compaction 双策略口径 | **M95 做**：预算内确定性整形（提取共享 `HeadTailTrimmer`，同类逻辑第二份即抽共享类） |
| 3 | 工具定义 hash pin（rug pull 侦测） | RESIDUAL 无此登记——外部调研新增面 | Invariant Labs tool poisoning / rug pull（审批后偷改描述）+ CSA 指南建议「定义 hash pin + 变更即拒」 | **M96 做**：会话内 pin + 漂移 fail-closed 剔除，零新顶层导出 |
| 4 | 区分性检索数据集（A3） | RESIDUAL R1/N10：mock 池对 BM25 饱和（recall 1.000 无区分度） | METR time-horizon / SWE-bench 饱和后的评测共识：评测重心转向「有区分度的长时程任务」 | **M97 做**：零凭据构建分级池（长文档+干扰项+多跳），mock 档即可证区分度；真实档仍 fail-closed |
| 5 | 属性套件双 RNG 收敛（H9） | RESIDUAL §2 H9：`seededRandom.ts`（int 含下不含上）vs `harness.ts`（int 双端含）两套 int 语义 | Braintrust 评测三要素之「可重复运行」——单一 RNG 是重放可信的前提 | **M98 做**：删除 `SeededRandom`，唯一用户迁移到 harness `rng()`；seed 基线重录 |

**明确不做（本轮）**：
- **MCP 2026-07-28 无状态核心迁移**（SEP-2575/2567/2322/2243/2549/2663）：协议级大版本，需要独立规划轮；本仓 `PROTOCOL_VERSION=2025-06-18` 双栈兼容仍在支持窗口。→ R14 候选。
- **CapFlow source∧sink 外发确认门**（OpenAI Safe Url 模式）：污点 source × 外发 sink 联合裁决需要产品语义裁决（哪些工具算 sink、确认 UI 归宿主）。→ R14 候选。
- **sleep-time 记忆重组织**（Letta）：空闲期调度属宿主事件循环职责（内核不拥有事件循环）。→ 登记宿主职责。
- **「状态 = 回执链 fold」升格**：外部把 LangGraph time-travel / "The Log is the Agent" 列为架构级差异化——**本仓已是该形态**（事件流唯一事实源、上下文是投影、压缩游标事件化、checkpoint = 事件快照、replayDeterminism 判据钉住）。外部结论在本仓是「已实现」而非「待做」，对照细节见 §3。
- **缓存杠杆清单固化**：HinterBuild 清单逐条对照本仓——确定性 JSON（JCS 已是唯一 canonical）、时间戳后置（常驻指令无时间注入，实测确认）、工具全集发送（M93 monotonic 同向）、会话定模型（模型中立按会话装配）、fan-out 预热（内核无 fan-out 路径）——全部「已实现」或「不适用」，不新增里程碑。

## 1. 外部前沿快照（2026-11）

### 1.1 上下文工程

- **Anthropic「注意力预算」**（effective context engineering for AI agents）：token 累积导致
  context rot，目标是「最小高信号 token 集」；write/select/compress/isolate 四类操作。
  本仓检索供给编排（BM25∪语义+改写+精排）与降档阶梯即 select/compress 的实现；M94 的
  回合读数把「注入了多少」变成一等账目，补齐 select 的度量面。
- **Anthropic Context Editing**：服务端上下文编辑四参数 `trigger` / `keep` / `clear_at_least` /
  `exclude_tools`——与本仓逐一同构：`trigger` ⇔ `snipAtRatio`、`keep` ⇔ `keepRecentToolResults`、
  `exclude_tools` ⇔ `exemptTools`、`clear_at_least` ⇔ 外溢预览的有界性。**本仓 2025-09 起即
  客户端侧实现了同一组合子集**；缺的是「清了什么」的统一观测（M94 补齐）。
- **LangChain Deep Agents**：单结果 >20K token 写盘换「路径+预览」⇔ 本仓 `ToolResultSpiller`
  （G25 起 spill 一等）；85% 窗口触发结构化摘要 ⇔ 压缩触发信号；子代理隔离回收报告 ⇔
  委托链。「原始历史不可变、只改视图」与本仓投影纪律一致——**唯一差异**：deepagents 的
  spill 阈值 20K token 是全局单值，本仓按工具覆盖（`toolPolicies`）更细。
- **OpenAI Agents SDK**：`AutoCompactionSession` 谓词触发 + trimming/compaction 双策略；
  「挂起工具调用跨压缩边界」状态一致性——本仓 `ToolRoundSanitizer` 已处理孤儿轮。

### 1.2 Prompt caching

- Anthropic（显式断点 ≤4、最小前缀 1,024–4,096 token、TTL 5 分钟刷新/1 小时 2x、写 1.25x 读
  ~0.1x）、OpenAI（全自动 ≥1,024 token、128 token 增量、`prompt_cache_key` 路由）、
  DeepSeek（磁盘 KV 全默认、命中 1/10 价）——三套语义差异印证 M64 起的「归一化读数」路线：
  内核只信 usage 字段回填，不预设 provider 行为。
- **HinterBuild 静默失效器清单**对照：system 提示时间戳（本仓无——实测确认）、请求 id 注入
  （遥测走独立 JSONL，不进 prompt）、schema 非确定序列化（JCS 单一 canonical）、按用户裁剪
  工具子集（M93 monotonic 只增）、改写历史（投影确定性 + L2 判据）——**全部已防**。

### 1.3 可观测与评测

- LangSmith run/trace/thread 三层 + Braintrust「代表性数据+打分+可重复」+ Langfuse
  「先 tracing 后 scoring」——本仓回执链即 trace 层，`eval:longtasks` 即数据集+打分；
  **缺口**是「轨迹评测器消费回执链」（离线 fold 打分）——R14 候选，本轮不动。
- METR time horizon（~7 个月翻倍→修订后 131 天）与 SWE-bench 饱和：长任务评测应度量
  「单位任务时长的上下文/预算消耗曲线」——本仓 `tokens/solved`（M84/M78）已是该口径。

### 1.4 安全

- **CaMeL**（DeepMind，AgentDojo 上「实质解决」）：privileged/quarantined 双层 + 数据流/
  控制流双标签。本仓 CapFlow（M59）同源；**差异**是 CaMeL 有控制流标签——R14 候选。
- **f-secure LLM Systems**：quarantined 组件动态生成结构化数据替代自由文本——本仓
  injected-untrusted 能力维度（M68）已走结构化裁决。
- **Spotlighting**（delimiting/datamarking/encoding）：本仓注入护栏按信任级扫描+隔离；
  定界化已在供给渲染（`RetrievalContextSupply.renderTail`）。定界符**随机化**与确定性投影
  冲突（破坏 L2 重放等价与缓存前缀）——裁决：会话级种子 + 事件内留证，不改投影字节，
  现状维持。
- **自复制注入 / 感染曲线**（Prompt Infection；OpenAI 2025-11 承认 frontier challenge）：
  污点跨委托传播——本仓 CTA（M33）已做污点格；「沿委托链继承污点集合」是增量，R14 候选。
- **OpenAI「source∧sink」**（2026-11）：注入防御从字符串匹配转向约束 sink 爆炸半径——
  见 §0 明确不做第 2 条。
- **MCP tool poisoning / rug pull**（Invariant Labs 2025-04；CSA 指南）：定义内藏注入指令 +
  审批后偷改描述；缓解共识 = 定义 hash pin + 变更即拒 + 重新审批。→ **M96**。

### 1.5 协议

- **MCP 2026-07-28**（无状态核心）：握手与 `Mcp-Session-Id` 退役、请求自包含（`_meta`）、
  MRTR 取代 elicitation/sampling/roots 长连流、头路由（`Mcp-Method`/`Mcp-Name`）、目录缓存
  （`ttlMs`/`cacheScope` + 确定性排序）、Tasks 转正扩展 + `tasks/update`、OAuth 收紧、
  Roots/Sampling/Logging 弃用（12 个月窗口）。「显式 handle 作工具参数」与本仓能力化设计
  同构。→ R14 独立规划轮。
- A2A v1.0（Linux Foundation，150+ 组织）：Agent Card 可作委托链「能力宣告」来源——R14+。
- AG-UI 1.0：bridge 模式（agent 原生输出 → 标准事件投影）——本仓 `agui` 导出已走投影。

### 1.6 可靠性

- Inngest/Temporal 步级 durable："a crash costs you one step"——本仓 checkpoint + 事件快照
  + resume 对账（M34）已覆盖；「步骤边界 = LLM 调用 + 工具执行」隐式 checkpoint 与本仓
  事件流粒度一致。
- LangGraph Replay/Fork：Replay = 从回执重建投影（本仓 L1/L2 判据已钉）；Fork = 链上追加
  分支标记（本仓 rollbackTombstone 同族）。
- 事件溯源守则（replay match 率 / state hash / 耗时作为采用前基准）：本仓 replayDeterminism
  （L1 逐字节）+ compactionDeterminism（L2 逐字节）已是更强口径。

## 2. 内外映射总表

| 外部实践 | 本仓对应 | 状态 |
| ---- | ---- | ---- |
| Context Editing 四组合子 | spillPolicy/shapers（snipAtRatio/keepRecent/exemptTools） | ✅ 机制齐，缺观测 → M94 |
| deepagents spill-to-store | ToolResultSpiller + spillRead 读回 | ✅ 已实现 |
| trimming/compaction 双策略 | ContextShapers + CompactionComposer | ✅ 已实现，over_budget 缺口 → M95 |
| 原始历史不可变只改视图 | 事件投影（model-visible means logged） | ✅ 已实现 |
| 缓存静默失效器清单 | JCS/monotonic/无时间注入/确定性投影 | ✅ 全部已防 |
| 归一化缓存读数 | ContextCacheReadout + gapMs 分因 | ✅ 已实现（M64/M88） |
| tool poisoning / rug pull pin | —（无） | ❌ → M96 |
| CaMeL 双层标签 | CapFlow + injected-untrusted | ◐ 数据流已做，控制流标签 R14 |
| source∧sink 确认门 | —（无） | ❌ R14（需产品裁决） |
| 污点跨委托传播 | CTA 污点格 | ◐ 会话内已做，跨链继承 R14 |
| MCP 2026-07-28 无状态 | 2025-06-18 双栈 | ❌ R14 独立轮 |
| A2A Agent Card 能力宣告 | 委托链信任根 | ❌ R14+ |
| Replay/Fork 时间旅行 | L1/L2 判据 + rollbackTombstone | ✅ 等价机制已钉 |
| durable execution 步级 | checkpoint + resume 对账 | ✅ 已实现 |
| 轨迹评测器消费回执链 | eval 消费事件流 | ◐ R14 候选 |
| sleep-time 记忆重组织 | —（事件循环属宿主） | 登记宿主职责 |

## 3. 「日志即真相」对照结论（外部 #3 建议的落地状态）

外部调研把「状态 = 审计日志的确定性 fold」列为架构级差异化建议。本仓现状逐条对照：

| 外部建议 | 本仓事实 | 结论 |
| ---- | ---- | ---- |
| append-only 事件日志唯一事实源 | `AppendOnlyEventLog` + 回执链（Ed25519/JCS/Merkle） | 已实现且更强（签名链） |
| 上下文 = 日志投影 | `ContextAssembler.build(events)`（model-visible means logged） | 已实现 |
| replay = fold + 验证指标 | replayDeterminism（L1 逐字节）+ compactionDeterminism（L2 逐字节） | 已实现（更强口径） |
| 状态快照从日志派生 | checkpoint = 事件快照；压缩游标事件化可恢复 | 已实现 |
| 修正也是新事件 | rollbackTombstone / 追加式修正 | 已实现 |

→ 不新增里程碑；本节作为外部架构建议的**清账记录**（避免后续轮次重复调研）。

## 4. 本轮五方向的证据→设计→验收

### 4.1 M94 统一工具结果预算读数

- **证据**：RESEARCH-J §4.2-4（三处决策无统一口径观测）；实测面——spill 只 `log.debug`
  （tool.spilled）、shapers 只 `log.debug`（context.shapers）、snip 无独立观测；哨兵 context
  分区只有缓存读数，无预算读数。
- **设计**：`ToolResultBudgetReadout` 契约（ports/composition，照 `ContextCacheReadout` 形状：
  单槽最新 + Σ 累计）+ `ToolResultBudgetLedger`（observability）+ 埋点——管线 spilled（count
  + bytesSaved）、shapers trimmed/snipped（count + charsSaved）；`TurnRunner` 每步捕获、
  `AgentTurnFinalizer` 统一冲账、`KernelSentinel` context 分区呈现（absent ≠ degraded）。
  **口径钉住**：spill（字节，落盘时）优先于 trim（字符，构建时）——已 spill 结果预览 ≤
  previewBytes < trim 阈值，二者不叠加；判据显式钉住该不变量。
- **验收**：`m94-tool-result-budget-readout`——契约/台账/埋点/哨兵四点机检 + 单测（spill 与
  trim 不叠加、Σ 口径只累计带节省值的读数）。
- **风险**：埋点改动 `ToolResultPipeline`/`StepContextBuilder` 签名——全部走 options 可选
  字段，缺省 undefined = 零行为（M65 同款纪律）。

### 4.2 M95 tail 侧整形收口

- **证据**：K §6.2 根因——long-mid 场景 `messagesOut` 恒 3、tail 每条 ~2.3K 字 vs 3K 预算，
  `compose.over_budget` 只 log；压缩目标段截断已被实测回滚（白截长说明不救 tail）。
- **设计**：`CompactionComposer.compose` 丢弃循环终止后仍超预算时，对 tail 内**每条**超
  「单条 token 上限」的消息做确定性头尾整形（保留最新一条不整形的兜底不变）；上限 =
  声明式常量（消息预算 × 比）；头尾整形逻辑从 `ContextShapers` 提取共享 `HeadTailTrimmer`
  （第二份手写即抽共享类）；整形后仍超才 log over_budget（诚实留痕）。
- **验收**：`m95-tail-shaping`——构造「pinned+摘要+单条超预算 tail」用例：整形后 `messages`
  落回预算；同输入重复 compose 逐字节一致（确定性）；pinned/摘要/最新一条不动；跨步同
  消息整形稳定（内容决定形状）。
- **风险**：改 `compose` 输出会动 L2 压缩确定性判据——整形是内容确定性纯函数，重放等价
  保持；既有 compactionDeterminism 测试全绿为准。

### 4.3 M96 工具指纹 JCS 化（实施前机制修正）

- **证据**：外部（Invariant Labs rug pull + CSA 指南）；本仓 `notifications/tools/list_changed`
  已接线（M50）。
- **实施前机制修正（重要）**：深查发现网关 `McpGateway.assertToolIntegrity`（McpToolIntegrity，
  2026-10-24）**已实现 rug-pull 闸**——按 server 记录 name+description+inputSchema 的
  SHA-256 指纹，同名工具语义变化 fail-closed 拒绝、纯增删放行并重基线、
  `OMNI_MCP_ALLOW_TOOL_CHANGES=1` 运维放行档；网关两处 `listTools` 消费点**全部**过闸，
  客户端实现（SDK/手写/无状态）全覆盖。原设计的「适配器级 pin」**无直接消费者
  （listTools 只被网关调用）——属冗余，实施前裁撤**。
- **真实缺口（本轮修复）**：指纹序列化用 `JSON.stringify`（**键序敏感**）——服务端重排
  同一 schema 的键序（重启/重序列化常见形态）即指纹「变」，误触 rug-pull 闸把正常工具
  掐到进程重启（假阳）。修复：`Canonical.stableStringify`（key 字典序 + 剔除 undefined，
  数组保序）——键序不敏感后只有**语义内容**变化才算漂移。
- **验收**：`m96-tool-definition-pin`——键序重排不触发漂移（假阳关闭）；同名工具描述/
  schema 语义修改仍 fail-closed（rug-pull 本体）；纯增删放行并重基线；运维放行档生效。
- **风险**：指纹值变化（旧指纹不兼容）——指纹只在内存中（重启即重学习），无持久化兼容
  问题；诚实边界不变：跨重启固定属宿主职责（原类 JSDoc 已登记）。

### 4.4 M97 区分性检索数据集（A3）

- **证据**：RESIDUAL R1/N10——mock 池对 BM25 饱和（四组 recall/MRR 全 1.000），机制闭环
  已证但**质量结论无区分度**；外部评测共识（SWE-bench 饱和后转长时程/有区分度集）。
- **设计**：新增分级池（easy/medium/hard）：长文档 haystack（≥30 文档）+ 词面干扰项 +
  多跳查询；`eval:inject --pool discriminating` 选择池；mock 档跑通四组对照，**hard 档
  baseline recall < 1.000**（区分度存在的可机检事实）；真实模型档仍 fail-closed（R1 不变，
  数据集就绪等凭据）。
- **验收**：`m97-discriminating-pool`——池文件 + 脚本接线 + hard 档区分度数字入 RESEARCH-L
  §5（机检读数字符串）。
- **风险**：BM25 在强词面重叠池上仍可能饱和——池设计先小规模试跑调干扰项强度再定稿。

### 4.5 M98 双 RNG 收敛（H9）

- **证据**：RESIDUAL §2 H9——`tests/property/support/seededRandom.ts`（int = minInclusive,
  maxExclusive）vs `tests/property/harness.ts`（int = min, max 双端含）；语义差会让移植的
  属性用例静默改分布。
- **设计**：唯一用户 `kernelInvariants.property.test.ts` 迁移到 harness `rng()`（int 调用点
  换双端含语义），删除 `seededRandom.ts`；属性套件全量重跑记录新 seed 基线。
- **验收**：`m98-rng-convergence`——`seededRandom.ts` 不存在 + 唯一实现 + 属性套件 500 例
  全绿；RESIDUAL §2 H9 移除 + §4 留痕。
- **风险**：迁移改变生成分布 ⇒ 可能暴露新反例——若出现，按 M87 先例：先修实现再记账。

## 5. 实测与数字回填（M97，2026-11-18）

`npm run build && npm run eval:inject -- --pool discriminating`（mock 档，零凭据，可复现）：

| 池 | 组 | recall@k | MRR | hits/cases |
| ---- | ---- | -------- | --- | ---------- |
| easy（饱和确认档） | baseline | 1 | 1 | 10/10 |
| medium（同模板邻居噪声） | baseline | 1 | **0.95** | 10/10 |
| medium | +reranker | 1 | **1** | 10/10 |
| hard（交叉引用污染 + 别名释义） | baseline | **0.8** | **0.3** | 8/10 |
| hard | +reranker | 0.8 | **0.8** | 8/10 |

**hard 档 baseline recall 0.8 < 1.000**——区分度存在的可机检事实（M69 缺省池四组恒
1.000/1.000 的饱和假象被打破）。池的机制价值首次可见：

1. **MRR 的组间方差**：hard 档 baseline MRR 0.3 → +reranker 0.8——mock 精排（字符
   bigram 序数）的价值在缺省池上恒不可测（1.000→1.000），在 hard 档上第一次有了
   可测的改善幅度；
2. **三轮设计修正**（诚实留痕）：v1 把目标别名放进全部干扰事实——别名 idf 崩塌，
   hard 档仍饱和（1.000）；v2 拉长答案文本过冲到 0/10（地板饱和，无改善空间）；
   v3 = 逐案可变混淆数（1–4 条）+ 邻居噪声只提邻居别名（保住目标 token idf）。
   **review-r13 第三次修正（P1-2）**：v3 的邻居别名映射 `(sibling+3)%20` 实际每案泄漏
   1–2 条目标别名（idf 标定失真）——已改为显式避让（撞上即 +1）+ 池纯度自检判据
   （`tests/unit/discriminatingPoolSelfCheck.test.ts`，答案不重复 / 非档案不提目标 id /
   邻居不泄漏目标别名）；修正后实测数字不变（hard baseline 0.8 / MRR 0.3→0.8——测量
   对泄漏稳健，但标定依据现已与实现一致）。
3. **真实模型档不变**：`--provider deepseek` 等仍 fail-closed 等凭据（R1/N10）；
   数据集已就绪，凭据到位即可回填质量列。

缺省池回归：`npm run eval:inject`（default）四组 1.000/1.000 不变——缺省口径零破坏。

## 6. 来源清单

外部调研主来源（全量 URL 见调研底稿会话；以下为一手规范/研究）：

- Anthropic: Effective context engineering for AI agents；Context Editing docs；prompt caching
  docs + cookbook；advanced tool use
- LangChain: Deep Agents context engineering（docs + blog）；agent evals；LangGraph time travel
- OpenAI: Agents SDK sessions + session memory cookbook；prompt caching guide + cookbook；
  Designing AI agents to resist prompt injection（2026-11）
- Letta: agent memory；sleep-time compute（arXiv:2504.13171）
- Google DeepMind: CaMeL（arXiv:2503.18813）；f-secure LLM systems（arXiv:2409.19091）；
  Spotlighting（arXiv:2403.14720）；Prompt Infection（arXiv:2410.07283）
- MCP: 2025-11-25 changelog；2026-07-28 发布文（blog.modelcontextprotocol.io）
- Invariant Labs: MCP tool poisoning；CSA: agentic MCP security best practices v1
- A2A v1.0（a2a-protocol.org）；AG-UI 1.0（docs.ag-ui.com）
- Inngest durable execution；Temporal AI docs；event sourcing（Fowler + The Log is the Agent）
- METR: Measuring AI ability to complete long tasks（arXiv:2503.14499）；SWE-bench；Terminal-Bench
