# 2026-11 调研底稿 F：检索供给形态裁决（RAG）与主循环能力升级

> **性质**：调研底稿，不是路线图。候选里程碑须经用户裁决，才进 [ROADMAP.md](ROADMAP.md) 状态账。
> **时点**：2026-11-14；基线 `0.1.0-alpha.18`（HEAD `4462dac`），M0–M59 全部 done。
> **复现**：`npm run bench`（性能数字）；`npm run verify`（门禁）。
> **前置**：本轮起已完成文档清偿——20 份已完成里程碑的审计/提案/调研底稿删除，规划唯一源仍为 ROADMAP。

## 0. 一页结论

1. **「项目支持 RAG 吗？」——半支持，缺的是编排契约不是检索零件**。拉取式（`memory_search` 工具 + `RetrievalPort`）与语料级（ContextEngine / repo-map）已在位；**推入式「每步检索→上下文供给」没有统一端口**，语义召回默认关且只能 env 门开（`configFactory.ts:732`），无配置面、无降档链、无注入质量评测、无 bench 探针。
2. **RAG 的更优方案裁决**：不引外部向量库，走**三条已验证路线的组合**——①按查询路由的混合检索（BM25 零依赖默认 + 可选嵌入 RRF 混合 + agentic 工具检索，业界 2026 共识是「路由制」而非「一次选边」）；②上下文工程组合拳（compaction + memory + spill，Anthropic 实测 memory tool + context editing 比基线 +39%）；③**检索内容按 CapFlow 不可信来源处理**——业界 RAG 安全仍是「检测式」，本仓 M59 已是「结构式」，这是独有的差异化，应成为检索供给的设计基石。
3. **主循环：对照业界主流能力面（规划/待办/长时程/插话/自验证/并行工具/委派/子代理/预算/取消），内核已全部在位**。真缺口只有两处组合编排：「上下文工程策略面」（压缩/外溢/裁剪/检索注入/记忆各自能用，但组合编排是隐式代码路径而非声明式策略）与「prompt cache 命中率」（端到端成本最大杠杆，目前只是被动测量）。
4. **性能**：本地每步热稳态 0.74–0.86 ms（M8 后），**不是瓶颈**；本地剩余大头是冷索引 3.07 s（一次性，M8-P3 遗留）。端到端视角，检索供给落地后检索路径必须进 bench 与评测，避免「能力加了、账没记」。

## 1. 仓内盘点（事实）

> **后续闭合（2026-11-14）**：本节标 ⚠️ 的两处缺口已由 M63（上下文工程策略面）与
> M64（prompt cache 一等公民）闭合；检索/缓存后续链条见 [RESEARCH-2026-11G.md](RESEARCH-2026-11G.md)。

### 1.1 检索栈已有零件

| 零件 | 文件 | 状态 |
| ---- | ---- | ---- |
| 检索端口（拉取式） | `src/contracts/ports/retrieval/retrievalPort.ts` | ✅ `@beta`：`index/search/remove?/retainSession?/releaseSession?`，第三方可实现 |
| BM25 内核 | `src/kernel/search/bm25Index.ts` + `adapters/retrieval/bm25MemoryIndex.ts` | ✅ 默认后端（`bm25-memory`，有界 FIFO 4096 docs / 8 MiB） |
| 嵌入端口 | `src/contracts/ports/model/embedding/embeddingPort.ts` | ✅ `dim/embed/preload?/flush?`，query/document 双角色 |
| 嵌入适配器 | `adapters/embedding/transformersEmbeddingAdapter.ts` + `diskCachedEmbeddingAdapter.ts` | ⚠️ 可选依赖动态 import；env `OMNI_SEMANTIC_RECALL=1` 才构造（`configFactory.ts:732`），无配置段 |
| 向量检索 | `src/kernel/context/semanticIndex.ts` | ⚠️ 内存稠密向量 + 暴力余弦；无 ANN/持久化（diskCached 只缓存向量不建库） |
| 混合排序 | `src/kernel/context/hybridRanker.ts` | ✅ BM25 ∪ 向量 RRF |
| 语料检索引擎 | `src/kernel/context/contextEngine.ts` + `queryStages/` | ✅ BM25+PRF / seedFusion / symbolFileFusion / layeredGraphFusion（生产 light 模式降档） |
| repo-map 注入 | `src/kernel/context/repoMapInjector.ts` | ✅ **推入式唯一先例**：检索→注入 system 尾消息 |
| 会话历史索引 | `src/kernel/core/sessionRetrievalIndex.ts` + `memorySearchTool.ts` | ✅ 事件自动索引 + `memory_search` 拉取工具 |
| 时间衰减族 | `adapters/memory/`（temporalGraphScorer / timeDecay / spacingEffect） | ✅ 记忆面打分已有 |

### 1.2 主循环已有能力（对照业界）

| 业界能力（2026 harness 共识） | 内核对应物 | 状态 |
| ---- | ---- | ---- |
| 规划注入 | `core/planning/taskComplexityClassifier.ts`（复杂任务回合级强制规划指令） | ✅ |
| 待办工件 | `contracts/ports/runtime/todo.ts` + `todo_write`/`todo_read` 工具 | ✅ |
| 长时程状态 | `core/longHorizonCoordinator.ts`（磁盘三件套 + primer + PreCompletionChecklist） | ✅ |
| 插话转向 | `core/steering/`（分类器 + 词表 + 队列） | ✅ |
| 自验证 / 完成闸门 | `CompletionGate` + `ReviewPort`（`turnRunner.ts:86-93`）+ `SelfVerifyingToolPort` + `evidenceLedger` | ✅ |
| 并行工具 | `core/loop/toolScheduler.ts`（读并行 / 写屏障） | ✅ |
| 生命周期钩子 | `stepToolExecutor.ts` pre/post 钩子 + 门禁链 | ✅ |
| 委派 / 子代理 | 委托链（M37/M42）+ `adapters/tool/workflow/subagentTool.ts` + `autonomy/workflowRunner.ts` | ✅ |
| 预算与降档 | 软硬 token 预算 + M57 回合成本信封 + `BudgetDegradeSignal` | ✅ |
| 韧性 | LoopGuard / poisonToolTracker / 取消分类（M49）/ fallbackModel / 400 强制压缩重试 | ✅ |
| 记忆 | M40 治理（provenance/准入/墓碑）+ workflowMemory + failureReflection | ✅ |
| **上下文工程策略面** | compactor / spiller / shapers / 检索注入 / memory 各自能用，**组合编排是隐式代码路径** | ⚠️ 缺口 |
| **prompt cache 命中率** | `contextPrefixMeter` + `promptCacheUsageReader` 被动测量，未入哨兵/审计/策略 | ⚠️ 缺口 |

### 1.3 性能基线（引 [RESEARCH-2026-11.md](RESEARCH-2026-11.md)）

热稳态 full ≈ **0.74–0.86 ms/步**（core 0.6 + 工具规划 0.28 已被 M8-P1 短路压缩 + repo-map 0.14 + 压缩 0.07）；`midSessionRatio` 2.01×；冷索引 3.07 s 一次性（M8-P3 遗留，未做隔离探针不动）。**结论：内核本地每步开销已非瓶颈，性能叙事应转向端到端（provider prompt cache 命中率、检索供给成本）。**

## 2. 外部调研（2026-11 时点）

### 2.1 RAG vs 长上下文 vs agentic retrieval：从「一次选边」到「按查询路由」

2026 年共识：检索没有死，被路由化了——同一个系统内按查询特征在**长上下文（小而高频的语料直接塞）/ 传统 RAG（单跳便宜查询）/ agentic 检索（多跳与模糊问题，模型迭代取证）/ 微调（风格与行为而非事实）**之间逐次路由。代价面：agentic RAG 检索质量更高但计算成本显著；长上下文对超大语料有 lost-in-the-middle 退化。RAG 选错形态的三种情形：知识是行为性/隐式的（该微调）、检索质量无法靠切块/嵌入/重排修复、语料小到直接塞上下文。

**对内核的含义**：内核不做「一个 RAG 模块」，做「检索供给的路由策略」——BM25 零依赖默认（已有）、嵌入可用时 RRF 混合（零件已有）、多跳留给 agentic 工具面（已有）。外部向量库/ANN **不进内核**（零依赖纪律 + §8 定位）；需要持久向量库的嵌入者实现第三方 `RetrievalPort`/`EmbeddingPort` 注入——端口即缝。

### 2.2 记忆系统格局（Mem0 / Zep / Letta）

三家分别押注：Mem0 = 混合召回（语义嵌入 + BM25 + 实体匹配）与语义/情景/程序三类记忆；Zep = Graphiti 时序知识图谱（事实带 valid-from/valid-to）；Letta = MemGPT 式自编辑记忆（记忆在 agent 内部）。格局启示：**检索融合（多路召回）与时间治理（事实时效）是两个公认的一等公民**。内核对照：多路召回零件已有（BM25+RRF）；时间治理已有（temporalGraphScorer / timeDecay / spacingEffect + M40 墓碑）；缺的是把这两者接入**推入式供给路径**（目前只服务拉取式 recall）。

### 2.3 上下文工程（Anthropic 官方数据）

Anthropic 2025-11～2026-03 的工程口径：长跑 agent 的上下文管理三板斧 = **compaction（压缩）+ memory tool（模型自管持久记忆）+ context editing（旧工具结果清理）**，实测 memory tool + context editing 合用比基线 **+39%**（context editing 单独 +29%）。内核对照：compaction（M8/M19）✅、大结果外溢（spiller）✅、旧轮剪枝（shapers）✅、memory 工具（M40）✅——**单件全在，缺的是「策略组合」的声明式面**（何时清、清多少、注入多少检索、预算联动降档），这正是 2026-03 Anthropic「memory, compaction, and tool clearing 组合」一文的主题。

### 2.4 Agent harness 能力面（Claude Agent SDK 口径）

业界 harness 的能力清单：agent loop + 内置工具 + hooks + sessions + permissions + **subagents** + Skills + MCP。对照 §1.2 表：内核对应物全部在位且多数更强（审计/证书/门禁是业界 harness 普遍没有的）。**结论：主循环能力升级不应再加单件，应做两处组合编排（策略面 + cache 命中率）+ 检索供给的编排契约。**

## 3. 差距矩阵（按价值/风险排序）

| # | 差距 | 证据 | 价值 | 风险 |
| - | ---- | ---- | ---- | ---- |
| G1 | 推入式检索供给无编排端口：query 派生 → 多源路由 → 预算内注入 → provenance → 前缀缓存不变量，全链无契约 | §1.1（RepoMapInjector 是唯一先例）；§2.1/2.2 | 高（RAG 问题的正答 + 差异化） | 中（动 stepContextBuilder 核心路径） |
| G2 | 语义召回默认关且只能 env 开：无配置段、无降档链（无嵌入器时静默 BM25-only 的诚实标记） | `configFactory.ts:732` | 高（把已有零件扶正为产品能力） | 低（装配层 + 校验器） |
| G3 | 注入检索无评测无基准：LongMemEval 代理只测 `LongTermMemoryPort.recall`（拉取式），不测注入路径；bench 无检索探针 | `kernel/eval/longMemEval.ts` 头注；`scripts/bench/run.mjs` 探针表 | 中（先测量后优化的纪律要求） | 低（评测/基准新增，不动生产路径） |
| G4 | 上下文工程组合是隐式代码路径：compaction/spill/shapers/注入/记忆无声明式策略面，预算降档联动分散 | §2.3 | 中高（业界数据支撑 + 本仓「声明式优先」宪法） | 中（配置面设计要克制） |
| G5 | prompt cache 命中率非一等公民：`prefixReuseRatio` 与 provider cache 读数未入哨兵/审计，动态尾策略无反馈回路 | `contextPrefixMeter.ts` / `promptCacheUsageReader.ts` | 中（端到端最大杠杆的观测面） | 低（只读读数 + 审计扩展） |

## 4. 升级候选（M60–M64 草案，裁决后进 ROADMAP）

| 候选 | 内容 | 预算 | 判据草案 |
| ---- | ---- | ---- | ---- |
| M60 检索供给编排（`RetrievalContextPort`） | contracts/ports/context 新端口；`kernel/context/retrievalContext.ts` 实现（query 派生策略 + BM25/混合路由 + 预算内注入 + CapFlow 不可信来源标记 + `appendDynamicTail` 唯一 system 尾消息不变量）；`Agent` 装配注入 | 16 h | `m60-retrieval-context` |
| M61 语义召回扶正 | env 门 → `semanticRecall` 配置段（off/on）+ 严格校验器 + KNOWN_KEYS；降档链（无嵌入器 → BM25-only + 诚实标记入 diagnostics）；磁盘向量缓存默认接线 | 10 h | `m61-semantic-recall-config` |
| M62 检索质量与性能基准 | bench 检索探针（索引构建/查询/注入延迟）；LongMemEval 代理扩展到注入路径（recall@k 对齐注入预算）；冷索引 TTL 停顿隔离探针（M8-P3 遗留补测后裁决） | 8 h | `m62-retrieval-bench` |
| M63 上下文工程策略面 | `defaults/kernel/contextPolicy.json` + `ResolvedConfig.contextPolicy`：压缩/外溢/裁剪/检索注入/记忆蒸馏的组合编排声明式化 + 预算降档联动 | 12 h | `m63-context-policy` |
| M64 prompt cache 一等公民 | `prefixReuseRatio` + provider cache 读数入 `kernel.diagnostics()` 分区与 AAT 审计字段；动态尾策略按读数裁决优化项 | 6 h | `m64-prompt-cache-evidence` |

**门禁影响（全部候选通用）**：顶层公开面 60/60 已封死（`api:check` + ROADMAP §8「先回 ≤55 再谈」）——新符号全走内核内部与子路径，**不加顶层导出**；`m4-source-lines` 上限 158,000 行需按 §10 决策日志先例带预算理由；新增测试文件同步 README 计数（`doc:check`）；新代码类方法化、无 `function`（`style:check`）；contracts 保持叶子（`boundary:check`）。

## 5. 明确不做（本轮）

- **外部向量库 / ANN 依赖进内核**（违反零依赖纪律；外部 RAG 后端经 `RetrievalPort` 第三方实现接入）。
- **第二套 RAG 框架 / 检索中间件层**（内核不做体验层，§8）。
- **workflow 自动重放**（P4 已裁：workflow memory 只提供参考轨迹）。
- **为检索引入模型服务依赖**（嵌入走 `EmbeddingPort` 可插拔，本地 ONNX 适配器保持可选依赖动态 import）。

## 6. 参考来源

- Anthropic：[Memory tool 官方文档](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool)；Effective harnesses for long-running agents（2025-11-26）；How Claude Code Got Better by Protecting More Context（2025-12-10，+39% 数据）；Context engineering: memory, compaction, and tool clearing（2026-03-20）。
- RAG 形态裁决：Is RAG Still Relevant in 2026 or Did Long Context Win?（Medium, 2026）；Is Agentic RAG worth it?（2026-01 实验研究）；2026 决策框架（何时 RAG 是错误选择）。
- 记忆系统：[Mem0 vs Zep vs Letta 对比](https://coworker.ai/blog/mem0-vs-zep-vs-letta)；[Zep 时序知识图谱论文](https://arxiv.org/abs/2501.13956)；Best AI Agent Memory Systems in 2026（Vectorize）。
- Harness 能力面：[Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview)；[How the agent loop works](https://code.claude.com/docs/en/agent-sdk/agent-loop)；[Subagents & Managed Agents](https://code.claude.com/blog/claude-code-agent-sdk-subagents-managed-agents)；Agent Harness Engineering（AddyOsmani, 2026-04）。

> 本文不直接改 ROADMAP——候选编号（M60–M64）经用户裁决后，按 [PLAN-2026-11-R5.md](PLAN-2026-11-R5.md) 并入状态账并同步 `planCheck.mjs` GATES。

## 7. 落地对照（2026-11-14 收口回填：M60–M64 vs §3/§4 判定）

| §3 差距 | 落地里程碑 | 关键数字（`npm run bench` / 冷索引探针实测，2026-11-14） |
| ---- | ---- | ---- |
| G1 推入式检索供给无编排端口 | M60 `RetrievalContextPort` | 供给端到端 **0.1845 ms/次**（600 篇 BM25、注入 4 条；off 档字节级零成本）；守卫丢弃 / 预算裁剪 / 审计留证全链判据钉住 |
| G2 语义召回 env 门 → 配置 | M61 `semanticRecall` 段 | 缺省 off 零行为变更；显式 mode 恒优先（env 为段缺省别名）；构造失败降档 + `SEMANTIC_RECALL_DEGRADED` 入哨兵（absent ≠ degraded） |
| G3 注入检索无评测无基准 | M62 bench 探针 + 注入模式 + 冷索引补测 | `retrievalSupply` 探针入列；`LongMemEval.scoreInjection`（独立索引 + 预算档位）；冷索引 TTL 停顿 **400 文件 36ms / 1200 文件 88ms**（摊销 ~1–3ms/s）——**维持 M8-P3「不做」裁决，首次有数字背书**；顺带清偿 bench 探针 1/2 休眠 API 债 |
| G4 上下文工程组合隐式 | M63 `contextPolicy` 降档阶梯 | 第 1 级恒开（既有）+ 第 2/3 级缺省全关（当前行为显式快照，字节级等价判据钉住）；LR-03 逃生口直通 |
| G5 prompt cache 非一等 | M64 内核级读数台账 | `ContextCacheReadoutLedger` 单槽 + 哨兵 context 分区 `cache` 字段；事件流面（usage 已带 cachedPromptTokens）保持单一真源，AAT 决策记录不加回合级遥测（诚实边界） |

**§0 一页结论逐条回看**：①「半支持」→ 推入式编排契约已落地（M60），语义召回扶正（M61）；②三条路线组合成立，外部向量库仍不进内核（§5 明确不做未被推翻）；③主循环单件全在位的判定经实施期代码盘点复核成立，缺口两处组合编排均已闭合（M63/M64）；④「检索供给落地后检索路径必须进 bench 与评测」已兑现（M62）。基准环境同 §1（win32-x64 / node v22.20.0）。
