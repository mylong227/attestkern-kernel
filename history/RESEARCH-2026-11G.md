# 2026-11 调研底稿 G：检索质量精排与缓存感知策略（R6 底稿）

> **性质**：调研底稿，不是路线图。候选里程碑须经用户裁决，才进 [ROADMAP.md](ROADMAP.md) 状态账。
> **时点**：2026-11-14；基线 `0.1.0-alpha.18` + R5 收口批次（M60–M64 已落地，HEAD 见 git log）。
> **前置**：原 RESEARCH-2026-11F.md（R5 底稿，随 R22 文档清偿退役；取回配方：git show 2ab1215^:docs/RESEARCH-2026-11F.md）已闭环——推入式检索供给/语义召回扶正/基准/策略面/读数台账全部落地并有判据。本轮回答「下一层优化在哪里」。

## 0. 一页结论

1. **prompt cache 命中率是 agent 的第一成本指标**：业界实测 agent 输入输出 token 比约 **100:1**，复用前缀主导账单（Manus 口径）；prompt caching 对长程 agent 负载降本 **41–80%**、首 token 延迟改善 **13–31%**（arXiv 2026-01 评测）。头部 coding agent 的命中率：Claude Code **92%** / OpenCode 89% / 落后 46%——差距就是账单差距。内核 M64 已把命中率变成一等读数，但**还没有以读数为输入的联动**（反馈回路缺右半边）。
2. **检索质量的下一步是「精排」与「改写」**：2026 共识管线 = 查询改写（多轮会话查询漂移修正）→ 混合检索（BM25 精确符号 + 语义）→ RRF 融合 → **cross-encoder 精排**。内核已有混合 + RRF（M61/U3），缺改写与模型精排；且 agentic 参考架构给出 **shift-left** 判断：离线把索引建好，比在线迭代改写便宜——与内核 ContextEngine 五级流水（BM25+PRF/symbolFusion/graphFusion）方向一致，应继续投资离线面。
3. **注入面的 CapFlow enforce 升级已有锚点**：M59/M60 v1 只留证 + 守卫丢弃；「检索内容流入 mutating sink」的结构化裁决是安全面的自然下一步（业界 RAG 安全仍是检测式，本仓是结构式——保持独有优势的纵深）。
4. 内核本地每步开销已非瓶颈（0.74–0.86 ms + 供给 0.18 ms），**性能叙事继续收敛到端到端三件事：命中率、检索质量、成本信封联动**。

## 1. 仓内现状（R5 收口后的事实）

> **后续闭合（2026-11-14）**：本表四类缺口已由 M65–M68 闭合（缓存守卫观测 / 查询改写 /
> 模型精排 / 注入面 CapFlow enforce）；检索对照的真实数字回填见 §7。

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

> 本文不直接改 ROADMAP——候选编号（M65–M68）经用户裁决后，按原 PLAN-2026-11-R6.md（随 R22 文档清偿退役；取回配方：git show 2ab1215^:docs/PLAN-2026-11-R6.md）并入状态账并同步 `planCheck.mjs` GATES。

## 7. 检索对照数字回填（M73，2026-11-14）

> **口径**：本节是 §3 四条候选「对照结论留真实模型部署时回填」的落账处。数字必须可复现：
> 同一命令、同一 case 池（20 case × BM25）、四组（off/off、+rewriter、+reranker、+both）。
> 回执 schema `omni-eval-inject/v1` 由 `scripts/evalInject.mjs --out` 落盘。

### 7.1 实测基线（mock 档：机制闭环，**不是**模型质量结论）

运行（2026-11-14，`win32` / Node `v22.20.0` / 提交 `23e029b`）：

```bash
npm run eval:inject -- --out .tmp/eval-inject-mock.json
```

| 组 | recall@k | MRR | hits/cases | 模型调用 | 墙钟 |
| -- | -------- | --- | ---------- | -------- | ---- |
| baseline（off/off） | 1.000 | 1.000 | 20/20 | 0 | 17 ms |
| +rewriter | 1.000 | 1.000 | 20/20 | 20 | 6 ms |
| +reranker | 1.000 | 1.000 | 20/20 | 20 | 8 ms |
| +both | 1.000 | 1.000 | 20/20 | 40 | 5 ms |

**诚实结论**：该确定性 case 池对 BM25 是天花板（答案事实是唯一含 `entity-i` 的文档），
四组召回指标饱和，**不能**据此判断改写/精排是否提升质量。`模型调用` 列是第二维机制证据：
`+rewriter` 每 case 恰调 1 次、`+reranker` 每 case 恰调 1 次、`+both` 2 次——证明两个端口
确实接在供给链路上，而不是「配置开了但没人调用」。质量数字留给 §7.2 的真实模型档。

### 7.2 真实模型档回填槽位

脚本已支持真实档（`--provider deepseek|openai|anthropic|ollama`，端点/默认模型/凭据环境
变量名来自 `scripts/eval/models.json`；也可用 `--base-url` / `--model` / `--api-key-env`
覆盖）：

```bash
# 有凭据时一条命令回填（示例：DeepSeek）
DEEPSEEK_API_KEY=... npm run eval:inject -- --provider deepseek \
  --out .tmp/eval-inject-deepseek.json
```

两条 fail-closed 保证「回填表里不会出现假真实数字」：

1. **缺凭据** → 退出码 2 + `MODEL_API_KEY_MISSING`，绝不回退 mock；
2. **端点不可达** → 先做一次最小探活，失败即退出码 2 + `MODEL_UNREACHABLE`。没有这道探活，
   改写/精排端口会按自身契约静默回退原序，四组数字退化成 baseline——看起来像真实结果。

| 日期 | provider / model | recall@k（baseline → +both） | MRR（baseline → +both） | 回执 |
| ---- | ---------------- | --------------------------- | ---------------------- | ---- |
| 2026-11-14 | deepseek / `deepseek-v4-flash`（openai 兼容） | 1.000 → 1.000 | 1.000 → 1.000 | `.tmp/eval-deepseek.json`（关键字段见 §7.3） |
| 2026-11-21 | ollama 形状 / 本地 `Qwen2.5-3B-Instruct`（llama-server b12603 OpenAI 兼容 @127.0.0.1:11434，CPU 推理） | **easy 1.000 → 1.000 / medium 1.000 → 1.000 / hard 0.800 → 0.800** | **easy 1.000 → 1.000 / medium 0.950 → 0.950 / hard 0.300 → 0.450（reranker +50%）** | `.tmp/eval-ollama-discriminating.json`（区分性池 30 case × 4 组；关键结论见 §7.4） |

> 回填纪律：真实档跑完后把 `--out` JSON 与本表同 commit 提交（或把 JSON 关键字段抄入本表），
> 并在「回执」列写 JSON 路径。**没有回执路径的数字不进本表**——与回执链「无证据不上账」同一纪律。

### 7.4 区分性池真实模型实测（2026-11-21，本地 Qwen2.5-3B CPU）

**R1 关闭跑**：M97 区分性池（easy/medium/hard × 10 case）× 4 组对照（off / rewriter / reranker / both），
真实模型 = 本地 `Qwen2.5-3B-Instruct`（llama.cpp b12603 `llama-server` 起 OpenAI 兼容端点
`http://127.0.0.1:11434/v1`，CPU 推理，别名 `qwen3:8b` 对齐 models.json；零凭据、零外发）。
回执：`.tmp/eval-ollama-discriminating.json`（schema `omni-eval-inject/v1`）。

| 档 | 组 | recall@k | MRR | hits/cases | 模型调用 | 墙钟 |
| -- | -- | -------- | --- | ---------- | -------- | ---- |
| easy | off/off | 1.000 | 1.000 | 10/10 | 0 | 20 ms |
| easy | +rewriter | 1.000 | 1.000 | 10/10 | 10 | 29,487 ms |
| easy | +reranker | 1.000 | 1.000 | 10/10 | 10 | 59,002 ms |
| easy | +both | 1.000 | 1.000 | 10/10 | 20 | 33,302 ms |
| medium | off/off | 1.000 | 0.950 | 10/10 | 0 | 16 ms |
| medium | +rewriter | 1.000 | 0.950 | 10/10 | 10 | 28,868 ms |
| medium | +reranker | 1.000 | 0.950 | 10/10 | 10 | 92,718 ms |
| medium | +both | 1.000 | 0.950 | 10/10 | 20 | 36,340 ms |
| hard | off/off | 0.800 | 0.300 | 8/10 | 0 | 35 ms |
| hard | +rewriter | 0.800 | 0.300 | 10 | 33,744 ms |
| hard | +reranker | 0.800 | 0.450 | 8/10 | 10 | 111,982 ms |
| hard | +both | 0.800 | 0.450 | 8/10 | 20 | 43,950 ms |

**质量结论**（诚实口径——本地 3B CPU 模型，非云端旗舰）：
1. **reranker 价值在真实模型下成立**：hard 档 MRR 0.300 → 0.450（+50%）——精排把「命中但排序差」
   的 case 前移；recall@k 不变（0.8，rerank 只能重排不能新增命中——机制边界如实）。
2. **rewriter 无增益**（hard recall/MRR 持平）：改写对三级池的别名/释义困难 case 无增量——
   与 M66 落地时的诚实边界一致（改写收益依赖 query 失真场景）。
3. **easy/medium 饱和不受模型强度影响**：供给质量结论在弱模型下同样成立（供给扛住了）。
4. **M97 质量结论闭合**：R21 审计待办「区分性池质量结论待真实模型跑」——真实模型（本地口径）
   下 reranker MRR +50% 增益可复算，rewriter 无增益如实。

### 7.3 真实模型实测（2026-11-14，宿主配置凭据）

运行（提交 `f384ece` / `win32` / Node `v22.20.0`）。凭据取自宿主配置
`~/omniharness.json` 的 `providerKeysDpapi.deepseek`，由内核 `DpapiConfig.open` 在进程内解密
后经环境变量交给脚本；**密钥不回显、不落盘**（`--out` 回执只含脱敏 meta）。

| 组 | recall@k | MRR | hits/cases | 模型调用 | 墙钟 |
| -- | -------- | --- | ---------- | -------- | ---- |
| baseline（off/off） | 1.000 | 1.000 | 20/20 | 0 | 60 ms |
| +rewriter | 1.000 | 1.000 | 20/20 | 20 | 24,683 ms |
| +reranker | 1.000 | 1.000 | 20/20 | 20 | 52,511 ms |
| +both | 1.000 | 1.000 | 20/20 | 40 | 73,793 ms |

**诚实结论**：真实档与 mock 档同样是**饱和**结果——该 20 case 池的答案事实是唯一含
`entity-i` 的文档，BM25 无需改写或精排即可命中。因此本表证明的是：①真实模型链路（探活 +
四组调用）确实跑通；②`modelCalls` 口径为 0/20/20/40，两个端口真的接在供给链路上。
它**不**证明改写/精排带来质量提升——那需要换有区分度的数据集（§4 N10 的裁决不变）。
本次回填解除的是 RESIDUAL R1 的「真实 provider 行仍为空」，不是「检索质量结论」。

回执关键字段（schema `omni-eval-inject/v1`）：`runMode=real` / `provider=deepseek` /
`adapter=openai` / `model=deepseek-v4-flash` / `cases=20` / `budget={maxSnippets:4,maxTokens:600}`
/ `gitCommit=f384ece` / 四组 `modelCalls=0,20,20,40`。
>
> 外部阻塞总账：[RESIDUAL.md](RESIDUAL.md) R1（真实模型凭据）；真实档的 fail-closed 与本地假端点
> 端到端路径已由 `tests/contract/evalInjectCli.test.ts` 钉住。
