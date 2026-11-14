# 2026-11 调研底稿 G：检索质量精排与缓存感知策略（R6 底稿）

> **性质**：调研底稿，不是路线图。候选里程碑须经用户裁决，才进 [ROADMAP.md](ROADMAP.md) 状态账。
> **时点**：2026-11-14；基线 `0.1.0-alpha.18` + R5 收口批次（M60–M64 已落地，HEAD 见 git log）。
> **前置**：[RESEARCH-2026-11F.md](RESEARCH-2026-11F.md)（R5 底稿）已闭环——推入式检索供给/语义召回扶正/基准/策略面/读数台账全部落地并有判据。本轮回答「下一层优化在哪里」。

## 0. 一页结论

1. **prompt cache 命中率是 agent 的第一成本指标**：业界实测 agent 输入输出 token 比约 **100:1**，复用前缀主导账单（Manus 口径）；prompt caching 对长程 agent 负载降本 **41–80%**、首 token 延迟改善 **13–31%**（arXiv 2026-01 评测）。头部 coding agent 的命中率：Claude Code **92%** / OpenCode 89% / 落后 46%——差距就是账单差距。内核 M64 已把命中率变成一等读数，但**还没有以读数为输入的联动**（反馈回路缺右半边）。
2. **检索质量的下一步是「精排」与「改写」**：2026 共识管线 = 查询改写（多轮会话查询漂移修正）→ 混合检索（BM25 精确符号 + 语义）→ RRF 融合 → **cross-encoder 精排**。内核已有混合 + RRF（M61/U3），缺改写与模型精排；且 agentic 参考架构给出 **shift-left** 判断：离线把索引建好，比在线迭代改写便宜——与内核 ContextEngine 五级流水（BM25+PRF/symbolFusion/graphFusion）方向一致，应继续投资离线面。
3. **注入面的 CapFlow enforce 升级已有锚点**：M59/M60 v1 只留证 + 守卫丢弃；「检索内容流入 mutating sink」的结构化裁决是安全面的自然下一步（业界 RAG 安全仍是检测式，本仓是结构式——保持独有优势的纵深）。
4. 内核本地每步开销已非瓶颈（0.74–0.86 ms + 供给 0.18 ms），**性能叙事继续收敛到端到端三件事：命中率、检索质量、成本信封联动**。

## 1. 仓内现状（R5 收口后的事实）

| 面 | 已有 | 缺口 |
| ---- | ---- | ---- |
| 检索供给 | M60 编排 + 守卫 + 预算 + 审计；混合检索 RRF（M61/U3）；ContextEngine 五级流水 | 查询改写（多轮漂移）；模型精排（现有 `fileReranker` 是启发式非 cross-encoder） |
| prompt cache | `appendDynamicTail` 唯一尾消息不变量；`ContextPrefixMeter`；M64 内核级读数 + 哨兵呈现；`CacheHitRateWatch` 坍塌告警（已有观测器） | 读数 → **策略**的回路：供给/repo-map 尾段每步变化即断尾缓存；无「按变更节流/冻结」策略；无命中率门限联动降档 |
| 安全纵深 | CapFlow v1（能力 ledger + 策略裁决 + 留证）；注入守卫丢弃 | 注入面 enforce：检索内容 → mutating sink 的结构化裁决（M60 审计事件已带锚点） |
| 评测 | LongMemEval 注入模式（recall@k / MRR + 预算档位） | 改写/精排前后的**对照基线**机制（数据裁决纪律） |

## 2. 外部调研（2026-11 时点）

### 2.1 prompt cache：第一指标 + 稳定前缀工程

arXiv 2026-01 对长程 agentic 负载的缓存评测：**41–80% 成本降低、TTFT 改善 13–31%**。生产案例：命中率 **85.8% ⇒ 输入成本 −77%**（零模型/上下文改动）；ProjectDiscovery **7% → 84%**，唯一手段是把动态工作记忆从 system prompt 挪到 user 消息（稳定前缀工程）。工程口径：system 与会话前缀**字节级稳定**，易变内容（时间戳/工具结果/记忆）后置；命中率作为多回合成本控制的一等指标监控。3 月一篇的诚实提醒：**缓存折扣率 ≠ 总成本下降**——上下文变更必须用「任务质量 + 总资源」评估，不能只看折扣。

### 2.2 检索质量：改写 + 混合 + 精排管线

SemEval-2026 Task 8 的训练自由管线（arXiv 2026-06）：dense+sparse 混合 + 受控查询改写，面向多轮会话；2026 参考架构共识：BM25（精确标识符/过滤）∪ 语义（意图）→ RRF → **cross-encoder 精排 top-k**；agentic 架构的 **shift-left** 判断：离线索引质量投资优先于在线改写迭代（与内核 ContextEngine 既有方向一致）。

### 2.3 对内核的含义（含 2026-11-14 实施前机制修正）

- **~~尾段节流~~（修正）**：原拟「尾段按内容指纹节流以延长 provider 缓存」——**机制不成立**：尾消息恒位于新增历史之后，即使尾字节稳定，新增历史已在它之前切断可缓存前缀；内核的 54%→81% 收益来自「动态内容后置」这一**位置学**（`StepContextBuilder` JSDoc 有受控对照记载），已实现且不可再增益。诚实结论：命中率的可行联动是**观测闭环**——M64 读数接 `CacheHitRateWatch` 活告警（命中率跌破门限即时呈现）+ 尾段内容变更频率入审计（为后续压缩频率调优留数据），不做伪节流器。
- 改写/精排必须走 `ModelPort` 可插拔（off 缺省、零行为变更、fail-closed 回退直查），并把 LongMemEval 注入模式作为对照基线（改写前 vs 改写后 recall@k）。

## 3. 升级候选（M65–M68 草案，裁决后进 ROADMAP）

| 候选 | 内容 | 预算 | 判据草案 |
| ---- | ---- | ---- | ---- |
| M65 缓存感知观测闭环（读数联动 + 机制修正） | M64 读数接 `CacheHitRateWatch` **活告警**（`hitRateFloor` 门限可配，缺省 off = 当前行为快照）；尾段内容变更频率计数入 M60 审计报告（`tailChanged` 布尔），为压缩频率调优留数据；**不做**尾段节流器（机制修正见 §2.3——尾字节稳定不延长 provider 可缓存前缀） | 5 h | `m65-cache-aware-tail` |
| M66 查询改写（multi-turn 漂移修正） | `QueryRewriterPort`（off 缺省）+ `ModelQueryRewriter`（ModelPort 可插拔）；**规则版裁撤**（实施前诚实复核：`TaskQueryDeriver` 已拼接最近 ≤3 条 user 消息，指代回填与既有派生功能冗余——价值只在语义级模型改写）；fail-closed 回退原查询；LongMemEval 注入模式对照（scoreInjection 接受改写器，对照结论留真实模型部署时回填） | 8 h | `m66-query-rewriting` |
| M67 检索精排（cross-encoder 可插拔） | `RerankPort`（ModelPort 可插拔，off 缺省）：supply 候选 top-2k → 模型精排 → top-k；`fileReranker` 启发式版作为无模型降档；预算联动（降档时跳过精排） | 12 h | `m67-cross-encoder-rerank` |
| M68 注入面 CapFlow enforce 升级 | 检索片段来源标记 → sink 裁决：`untrusted-content` 来源的数据流入 mutating 工具时 enforce 档拒绝（策略数据沿用 M59 `CapFlowRule`，新增 source=注入面规则维度）；v1 留证面已有，本项补 enforce 语义 + 影子档迁移 | 10 h | `m68-capflow-injection-enforce` |

**门禁影响**：同 R5（顶层不增、contracts 叶子、判据进 GATES、README 计数同步）；**`m4-source-lines` 余量仅 684 行（161,316/162,000）**——本轮净增必须随 commit 记账（§10 已立此规矩），或先行做减法（P2-7 余波：calibratedAutonomy 校验器迁移 + interjection/media 家族收敛是现成减项）。

## 4. 明确不做（本轮）

- **外部向量库 / ANN / 持久化向量存储进内核**（R5 裁决延续；`RetrievalPort` 第三方实现仍是唯一入口）。
- **在线多轮改写循环**（shift-left 判断：离线索引质量优先，在线改写一次成型、不做迭代循环——成本失控面）。
- **命中率作为硬预算熔断条件**（M57 成本信封才是硬门；命中率只驱动策略与告警，不做第二套熔断——两套硬门会互相打架）。

## 5. 参考来源

- [An Evaluation of Prompt Caching for Long-Horizon Agentic Workloads (arXiv 2026-01)](https://arxiv.org/html/2601.06007v2)——41–80% 降本 / TTFT +13–31%。
- Prompt-Cache Keys: Stable Prefix, KV-Cache Hit Rate（2026-06）——100:1 比例、命中率第一指标口径。
- [Spheron: Context Engineering for Production AI Agents (2026-06)](https://www.spheron.network/blog/context-engineering-production-ai-agents-kv-cache-long-context)——KV-cache 命中率与 prefix caching 工程。
- [Hybrid Retrieval and Query Rewriting for Multi-Turn RAG (arXiv 2026-06, SemEval-2026 Task 8)](https://arxiv.org/html/2606.28352v1)——训练自由改写 + 混合管线。
- [7 Hybrid Retrieval Techniques (Towards AI, 2026-02)](https://pub.towardsai.net/7-hybrid-retrieval-techniques-that-separate-professional-rag-from-a-naive-one-a50d8010e6eb)——BM25/密集/RRF/精排分工。
- A Reference Architecture for Agentic Hybrid Retrieval（2026-03）——shift-left 索引投资判断。

> 本文不直接改 ROADMAP——候选编号（M65–M68）经用户裁决后，按 [PLAN-2026-11-R6.md](PLAN-2026-11-R6.md) 并入状态账并同步 `planCheck.mjs` GATES。
