# 2026-11 调研底稿 J：内核能力深挖——分析、拆分、工具协调与「回溯 100%」

> 目的：回答「内核在分析、问题拆分、工具协调、提示词回溯上到底有多强、下一步深挖什么」。
> 结论先行：四轴的单件都在位，**真正的短板不是缺功能，而是缺「可证的质量度量」与「跨件编排」**；
> 「100%」只在**可复现层**（事件序 / 投影 / 重建 / 文件快照）成立，任务成功率不可能 100%——
> 把两者混为一谈，是下一阶段最危险的表述。

## 0. 一页结论

| 轴 | 现状（有证据） | 真正缺口 | 首个提升方向 |
| ---- | ---- | ---- | ---- |
| A 研究/分析 | 检索栈、repo-map、代码图、LSP、证据账本、自我验证、子代理全在；M77 真实跑分 5/5（60K） | 没有「假设 → 证据 → 结论」的结构化分析账本；分析结论不可机检 | A1 分析账本 + 结论引用检查 |
| B 问题拆分 | `plan_write/read/present`、`todo_write`、复杂度分类器、长时程三件套、子代理深度/并发 | 拆分质量无度量；无依赖图/关键路径；无显式重规划触发 | B1 拆分质量基准 + B2 依赖图 |
| C 工具协调 | 37 工具、暴露规划器（类别延迟加载 + `tool_search` 可恢复）、并行批 + **事件序确定性**、写类串行屏障、资源门、capflow、写时自验证 | 无依赖调度（只按读写/风险串行）；无冲突检测；无预算/成本感知选择 | C1 依赖调度 + C2 写冲突检测 |
| D 提示词回溯 | 回放逐字节一致（`replayDeterminism`）、压缩投影逐字节一致且零模型（`compactionDeterminism`）、checkpoint 事件+文件快照 + 在跑会话回卷 | **没有「回滚后下一次请求的 prompt 哈希 == 原请求」的端到端判据**；外部副作用不在快照内 | D1 prompt-hash 回放判据 |

## 1. 方法与证据

- 代码盘点：`src/kernel/core`（循环、checkpoint、长时程、暴露规划、证据账本）、
  `src/kernel/context`（压缩、前缀计量、代码图、检索）、`src/kernel/subagent`、
  `src/kernel/adapters/tool/{plan,verify,fs,shell,memory}`。
- 判据：`tests/contract/replayDeterminism.test.ts`、`compactionDeterminism.test.ts`、
  `rollbackTombstone.test.ts`、`checkpointLiveEvents.test.ts`、`checkpointPayloadBound.test.ts`、
  `sessionResumeConcurrency.test.ts`、`tests/unit/compactionInvariant.test.ts` 等。
- 数字：`npm run bench`（2026-11-15 复测）、`npm run eval:longtasks`（真实模型，
  flash/pro 各 5 任务，60K 档）、`npm run eval:inject`（R6 四组）。
- 限制：本底稿是**能力盘点与假设**，不是新实验结论；标注「待测」的项都不当作已证。

## 2. 轴 A：研究 / 分析能力

### 2.1 已有能力（按分析链路）

| 环节 | 实现 | 判据/证据 |
| ---- | ---- | ---- |
| 取信息 | `read_file` / `glob` / `grep` / `shell` / `web_fetch` / MCP | 工具注册与审批测试 |
| 找相关 | BM25 检索 + `RetrievalContextPort` 推入式供给 + repo-map + 代码图（`codeGraphIndex` / `layeredCodeGraph`） | `eval:inject` 四组（真实模型 recall/MRR 1.000，池饱和已标注）；bench `retrievalSupply` 0.215 ms/次 |
| 结构理解 | LSP 候选源（`lspCandidateSource`）、`codeReferenceGraph` | LSP 候选/图判据 |
| 结论校验 | `EvidenceLedger`（成功工具证据）、`SelfChecklist`、`CompletionGate`（回合末跑测试） | 完成闸门与证据账本判据 |
| 分工分析 | 子代理编排（深度/并发/工具子集/工作树隔离） | 子代理判据 + `worktreeOps` |
| 端到端 | M77 长任务跑分（真实模型） | 60K 档 5/5（flash 与 pro） |

### 2.2 细分缺口

1. **没有「假设-证据-结论」账本**：分析过程散落在 assistant 文本与工具结果里，事后无法机检
   「结论是否被证据支持」；`EvidenceLedger` 只回答「本回合有没有成功工具」，不回答「哪条结论由哪条证据支撑」。
2. **分析结论零引用**：`finalText` 不要求引用文件/行号/工具结果；对「可复核」承诺是实质缺口。
3. **检索池饱和**：`eval:inject` 四组 1.000 是**数据集天花板**，不能证明检索在真实语料上区分得开。
4. **无跨会话分析记忆**：session 检索索引存在，但没有「上次结论 + 证据」的可复用分析档。

### 2.3 提升方向

- **A1 分析账本（ClaimLedger）**：把「结论 id / 声明 / 支撑证据（工具结果 id、文件:行）/ 反例」落事件流，
  收尾时机械检查「无证据声明」并计入 verificationState。判据：构造 10 条结论（5 有据/5 无据），
  无据的必须被标出；成本 8–10 h。
- **A2 结论引用检查**：完成闸门扩展——改动类任务要求 finalText 至少引用 1 条工具证据，
  否则 `unverified`（不阻断纯问答）。判据：假完成夹具。
- **A3 区分性检索集**：构造 30 条「BM25 分不开、语义可分」的查询（改写/同义/跨文件），
  作为 `eval:inject` 的第二数据集，报告 BM25-only vs 混合的差距。成本 6 h（不调模型即可造）。
- **A4 分析档复用**：把「结论 + 证据 + 时间」写入长期记忆命名空间，下一会话按需 recall。成本 10 h。

## 3. 轴 B：问题拆分能力

### 3.1 已有能力

- **显式计划**：`plan_write` / `plan_read` / `plan_present`；计划是文件而不是上下文，跨压缩存活；
- **待办**：`todo_write` / `todo_read`（步骤状态）；
- **触发**：`TaskComplexityClassifier`（复杂任务自动进 plan / 长时程）；
- **长时程**：`LongHorizonCoordinator` + `longHorizonProtocol`（progress / verify / 状态件三件套）；
- **并行分工**：子代理（深度、并发、工具子集、工作树隔离）、`workflow` 定义（DAG + 并发）。

### 3.2 细分缺口

1. **拆分质量无度量**：没有任何判据回答「拆得对不对/粒度是否合适/依赖是否漏」；M77 只测端到端。
2. **计划是线性清单**：`todo` 无依赖边、无关键路径、无并行度标注；子代理并发靠人工指定。
3. **重规划无显式触发**：失败后是否改计划取决于模型自觉；`LongHorizonCoordinator` 只记录失败计数，
   不触发计划修订。
4. **子任务失败传播**：子代理失败会回传，但父级没有「降级/换路/缩小范围」的声明式策略。

### 3.3 提升方向

- **B1 拆分质量基准（DecompositionBench）**：10 个任务 × 人工标注的「最小步骤集/依赖边」，
  用 plan 文件与执行轨迹对照，度量「覆盖/冗余/顺序违规」。判据：脚本 + 固定夹具，零模型可跑一半；
  成本 8 h。
- **B2 计划依赖图**：`todo` 增可选 `dependsOn`，调度器按拓扑序放行、可并行步并行；判据：
  三节点依赖 + 并行分支的执行顺序。成本 10 h（动 plan 工具与调度，风险中）。
- **B3 重规划触发器**：连续 N 次同类工具失败 / verify 失败 → 强制 `plan_write` 修订并在回执留证；
  判据：注入失败脚本。成本 6 h。
- **B4 子任务降级策略**：子代理失败时按「重试一次 → 缩小范围 → 交回父级」声明式升级；成本 8 h。

## 4. 轴 C：工具协调能力

### 4.1 已有能力

| 机制 | 实现 | 关键事实 |
| ---- | ---- | ---- |
| 工具面控制 | `ToolExposurePlanner` + `toolExposureLexicon` + `tool_search` | 类别相关性先粗判，延迟加载可经 `tool_search` 恢复；未登记/alwaysVisible/无命中 ⇒ 全可见（fail-safe） |
| 并行 | `StepToolExecutor` 批执行 | 同批并行，但**事件落盘顺序 = 模型调用序**（`replayDeterminism` 逐字节判据） |
| 串行屏障 | `MUTATING_TOOLS` / 调度器 | 写类工具不并发（安全契约） |
| 资源门 | `ToolResourceGate` + `RuntimeLimits`（shell/process concurrency） | 并发上限 fail-closed |
| 权限/数据流 | 审批、沙箱、`capflow` | 执行前能力裁决（`mode=off` 属权威键） |
| 写时自验证 | `SelfVerifyingToolPort` | 改源码后跑受限测试，失败摘要回灌到该次工具结果 |
| 工具结果配对 | `ToolCallPairs` / `ToolRoundSanitizer` | 孤儿结果、截断轮次的确定性处理 |

### 4.2 细分缺口

1. **只有「读写/风险」串行，没有显式依赖调度**：两个读同一文件的调用可以并行（好），
   但「先写 A 再读 A」只能靠模型顺序发；没有声明式依赖。
2. **无写冲突检测**：两个子代理/并行工具改同一文件时，靠 `WorkspaceFileCoordinator` 的文件锁，
   但没有「冲突→回退→重排」的编排层。
3. **无成本/延迟感知选择**：`tool_search` 与暴露规划按相关性，不看「本地 vs 网络」成本。
4. **结果预算策略分散**：spill/truncate/摘要各自为政，缺统一「工具结果预算」口径与观测。
5. **错误分类不统一**：超时、拒绝、参数错、业务错在结果里可区分，但没有跨工具的统一 `ToolFailureKind` 供编排层决策。

### 4.3 提升方向

- **C1 依赖调度**：工具调用可选 `dependsOn: callId[]`（模型声明或规划器推导），执行器按 DAG 放行；
  判据：并行分支 + 汇合 + 循环拒绝。成本 12 h（核心路径，风险中高）。
- **C2 写冲突检测**：同批写同一路径 → 串行化并留证；跨子代理 → 冲突即回退到检查点。
  判据：双写同文件脚本。成本 6 h。
- **C3 成本感知暴露**：暴露规划器输入加「延迟/网络成本」标签，优先本地工具；判据：同义工具选择。
  成本 5 h。
- **C4 统一结果预算**：`ToolResultBudget`（按 token 的 spill/truncate 决策 + 观测字段）；成本 8 h。
- **C5 统一失败分类**：`ToolFailureKind` 进结果 schema，编排层据类型决策（重试/换路/放弃）；
  成本 6 h。

## 5. 轴 D：提示词回溯准确率——「100%」的正确表述

### 5.1 三层可复现性（已有证据）

| 层 | 含义 | 判据 | 是否可证 100% |
| ---- | ---- | ---- | ---- |
| **L1 事件序** | 同一脚本重放，事件流物理顺序逐字节一致（并行工具完成序不影响） | `tests/contract/replayDeterminism.test.ts` | ✅ 确定性输入 + 同版本 |
| **L2 投影** | 同一会话两次运行，模型看到的投影逐字节一致；压缩零模型调用 | `tests/contract/compactionDeterminism.test.ts` | ✅ 同上 |
| **L3 回滚** | checkpoint = 事件快照 +（可选）文件快照 + 在跑会话内存回卷 | `rollbackTombstone` / `checkpointLiveEvents` / `checkpointPayloadBound` / `sessionResumeConcurrency` | ✅ 在「快照覆盖域」内 |

`CheckpointManager` 的设计要点（代码可查）：回滚同时写磁盘与**运行中会话内存日志**
（`LiveSessionRewindPort`），否则下一步 write-behind 会把回滚覆盖（2026-10-03 P1 缺陷）；
标签/会话 id 走白名单（防模型可控参数路径穿越）。

### 5.2 不可证 100% 的部分（必须如实说）

- **模型采样**：同一 prompt 不保证同一输出；
- **外部副作用**：网络请求、外部进程、数据库写入不在文件快照内；
- **模型版本/端点变化**：prompt 重放一致，但模型行为会变；
- **非幂等工具**：重复执行可能产生不同结果。

### 5.3 缺失的关键判据（D1）

目前**没有**「回滚到检查点 K 后，下一步发给模型的 prompt 哈希 == 当时那次请求的 prompt 哈希」的端到端测试。
现有判据证明「事件重放/投影/压缩」确定性，但没有证明**回滚点上的请求等价**。

**D1 设计**：每次模型请求记录 `requestHash`（messages + tools 的 canonical 哈希）到事件流；
回滚后重建并在发请求前比对 `requestHash`；不一致即 fail-closed 并留证。
判据：10 个检查点 × 回滚 × 重建，要求 **10/10 哈希一致**；并注入「回滚后改一条消息」的变异，
要求判据变红。成本 8 h。

> 这才是可以追求「100%」的地方：**回溯重建的字节级一致率**，而不是任务成功率。

### 5.4 方向

- **D1 prompt-hash 回放判据**（P0，8 h）；
- **D2 副作用账本**：外部副作用（命令、网络）登记为可回滚/不可回滚，回滚时如实报告「不可回滚项」；成本 10 h；
- **D3 checkpoint 成本治理**：事件快照大小/文件快照字节上限已有（`checkpointPayloadBound`），补「回滚耗时 p95」基准；成本 4 h；
- **D4 跨版本回放**：记录内核版本 + 配置哈希，跨版本回放不一致时明确拒绝而非静默；成本 6 h。

## 6. 「100% 成功率」该怎么科学地说

1. **任务成功率**：不可能 100%；只能给「N 次尝试的成功率 + 置信区间 + 失败归因」。M77 已有 pass@k/pass^k 与失败拆解；
2. **可证不变量**可以 100%：事件序、投影、压缩重建、工具轮配对、回执验签、回滚事件快照——
   现有 6 类判据已钉住（见 §5.1 与 `rollbackTombstone` 等）；
3. **回溯准确率**建议定义为：`N` 个检查点回滚后 `requestHash` 一致的比例，目标 100%（D1）；
4. **对外表述纪律**：不说「100% 成功」，说「在确定性回放域内 100% 可复现；任务成功率另报」。

## 7. 方向清单（建议 M81–M88）

| ID | 方向 | 假设 | 判据 | 成本 | 风险 | 优先级 |
| ---- | ---- | ---- | ---- | ---- | ---- | ---- |
| D1 | prompt-hash 回放判据 | 回滚后请求可字节等价 | 10/10 哈希一致 + 变异变红 | 8 h | 低 | **P0** |
| A1 | 分析账本（ClaimLedger） | 无据结论可被机械标出 | 5/5 无据被标 + 5/5 有据不误报 | 10 h | 中 | P1 |
| B1 | 拆分质量基准 | 覆盖/冗余/顺序可度量 | 10 任务基线 + 前后对照 | 8 h | 低 | P1 |
| C1 | 依赖调度 | DAG 放行不损确定性 | 并行分支/汇合/循环拒绝 | 12 h | 中高 | P1 |
| C2 | 写冲突检测 | 双写可检测并串行/回退 | 双写脚本判据 | 6 h | 中 | P2 |
| A2 | 结论引用检查 | 假完成可被闸门拦 | 假完成夹具 5 例 | 6 h | 低 | P2 |
| B3 | 重规划触发器 | 连续失败可触发修订 | 注入失败脚本 | 6 h | 低 | P2 |
| C5 | 统一失败分类 | 编排层可按类型决策 | schema + 3 类结果 | 6 h | 低 | P2 |
| D2 | 副作用账本 | 不可回滚项可如实报告 | 外部命令回滚报告 | 10 h | 中 | P2 |
| A3 | 区分性检索集 | BM25 与混合可分 | 30 查询基线 | 6 h | 低 | P3 |
| B2 | 计划依赖图 | 拓扑调度可并行 | 3 节点依赖判据 | 10 h | 中 | P3 |
| D4 | 跨版本回放 | 版本漂移可检测 | 版本哈希拒绝 | 6 h | 低 | P3 |

## 8. 建议批次

- **第一批（P0/P1，约 36 h）**：D1 → B1 → A1 → C1。
  先拿到「回溯 100%」的可证判据，再拿拆分与分析的度量，最后动调度核心。
- **第二批（P2）**：C2 / A2 / B3 / C5 / D2。
- **不做**：把「任务成功率 100%」写进任何对外材料；用同一套 prompt 重放去证明模型行为一致；
  在没有 D1 判据前宣称「回溯无损」。

## 10. 落地记录（2026-11-15，M81–M83）

| 流 | 落地 | 证据 |
| ---- | ---- | ---- |
| B1 | M81 `DecompositionBench`：coverage / redundancy / order 三类度量，5 好 + 5 坏夹具 | `node scripts/eval/decompositionBench.mjs` → **10/10**；`tests/unit/decompositionBench.test.ts` 10 例；好计划 1.000，坏计划 0.680–0.900 |
| D1 | M82 `ModelRequestHash`（messages+tools 规范串）+ `model` 事件可选 `requestHash`；回滚重放逐字节等价 | `tests/contract/modelRequestHashReplay.test.ts` 2 例（含变异 `same=false`）；反证：不回滚重跑必红 |
| A2 | M83 `CitationChecker`：文件写类成功 + finalText 零引用 ⇒ `unverified`；`shell`/`remember` 不触发 | `tests/unit/citationChecker.test.ts` 12 例 + 接线 3 例；`FILE_WRITE_TOOL_NAMES` 单一口径进 contracts |

**边界**：A2 只覆盖文件写类（`write_file` / `edit` / `apply_patch` / `patch_candidates`）；
经 `shell` 落盘（`sed -i` 等）的回合不覆盖——这是方案 1 的语义边界，换方案 2
（`turnDiff.changedCount>0`）才能覆盖，已记录待裁决。
D1 的 `requestHash` 只覆盖 `messages + tools` 的最后一次实际请求（重试/降级会覆盖），采样参数变化仍判等价（刻意口径）。

**review 后修正（同日）**：
1. D1：`finalize` 不再把兜底摘要请求的哈希写进同名 `requestHash`（消除「本步请求 vs 兜底请求」歧义）；
   `invoke` 改为**覆盖写**，记录最后一次实际请求，压缩重试/降级自动覆盖；测试头同步口径。
2. A2：触发面补 `patch_candidates`；裸文件名规则收窄为**根级固定文件**（README/CHANGELOG/
   LICENSE/AGENTS/NOTICE/package.json），`Node.js` / `example.com` / `R10.A2` 不再误判；结果 id
   只认 `spill/job/call/checkpoint/ckpt/patch` 前缀或 ≥8 位十六进制；兜底路径（`TurnRunner`
   在 `finalTextOf` 后）补一次引用检查。
3. 写类名单收敛：`loopGuard` 直接复用 `FILE_WRITE_TOOL_NAMES`；`turnDiffHooks` 由其派生、仅排除
   `patch_candidates`（多路径无法用单基线追踪），不再各写一份字面量。
4. A2 覆盖 shell 落盘：判据增加 `workspaceChanged`（`TurnDiffTracker.changedCount > 0`）作为
   第二触发条件；只跑 `git status`（无变更）不触发。
5. B1：新增 `aliases`（逻辑 key → 真实步骤 id），补 `good-06-realistic-ids` 真实命名夹具；
   脚本加 `--plan` 外部输入与 `npm run eval:decomposition` 入口，回执去掉时间戳，源码回退前
   校验 Node ≥22.18。
6. 明确延后（P2，决策入账）：`model` 事件 payload 的类型契约（改 `EventFactoryPort` 会影响宿主
   实现与深路径导出，需单独版本）；citation 的「write + shell + 测试通过」验证证据规则（需语义
   判断，与「只检引用、不猜结论」冲突，保持保守误判但不阻断）；D1 的 overflow 重试探针（代码
   已覆盖最后请求，补探针成本高且对 MockModel 行为脆弱）。B1 的「缺 key 同时计 coverage 与
   order」是刻意重罚（夹具期望已固化，不视为缺陷）。

## 9. 参考（仓内）

- 回放/回滚：`tests/contract/replayDeterminism.test.ts`、`compactionDeterminism.test.ts`、
  `rollbackTombstone.test.ts`、`checkpointLiveEvents.test.ts`、`checkpointPayloadBound.test.ts`、
  `tests/contract/sessionResumeConcurrency.test.ts`。
- 上下文：`src/kernel/context/contextPrefixMeter.ts`、`compactionReconstructor.ts`、
  `src/kernel/core/checkpointManager.ts`、`src/kernel/core/longHorizonCoordinator.ts`。
- 工具/规划：`src/kernel/core/toolExposurePlanner.ts`、`src/kernel/adapters/tool/plan/*`、
  `src/kernel/subagent/subagentOrchestrator.ts`、`src/kernel/core/evidenceLedger.ts`、
  `src/kernel/adapters/tool/verify/selfVerifyingToolPort.ts`。
- 评测：`docs/RESEARCH-2026-11I.md`（M77/M78 实测）、`scripts/eval/longTasksRun.mjs`。

## 11. 盘点核实与工具暴露 A/B（2026-11-15）

### 11.1 仓库核实（全部命令实测）

| 项 | 值 |
| ---- | ---- |
| 版本 / tag | `0.1.0-alpha.23` / `v0.1.0-alpha.23` = `7925a17`（annotated） |
| 远端 | `origin/master` = 本地 HEAD；`origin/master..HEAD` = 0 |
| 全量 verify | exit 0：**352 文件 / 1,585 用例**、覆盖率 66.8 / 75.55 / 76.08、plan 80/145、cross 1,190 导出名 |
| 类预算 | `god:report`：817 类 / 超预算 **0** |
| 工作树 | 干净；工作树/临时分支（r10/*）已清理，仅剩主工作树 |
| 未闭环项 | 仅 **D90 外部采用**（ROADMAP §1，⏳ 0）与两项外部条件（npm token、app 重新 vendor）；代码侧无 TODO/FIXME（仅注释与评测夹具） |

### 11.2 工具暴露 A/B（同一 5 任务、同一 60K 预算、flash）

| 配置 | pass@1 | 步数 | tokens/solved | 失败 |
| ---- | ---- | ---- | ---- | ---- |
| **默认 `plan`（暴露规划开）** | **5/5** | 6–11 | **≈56K** | — |
| `OMNI_TOOL_EXPOSURE=off`（37 工具全量直载） | 4/5 | 7–8 | ≈77K | log-split 缺 `out/warns.log` |

**结论（实测，不是推断）**：暴露规划不是「省 token 的选修」——关掉后**成功率下降、tokens/solved 上升 38%**。
「流程更简化」的正确方向是**继续做上下文/工具的选择**，而不是加更多工具或加更多步骤。

### 11.3 下一层（只列有测量依据的）

1. **预算按 pilot p95 定**：30K→4/5、60K→5/5 且 4/5 仍越线；任务声明值应测出来，不是拍出来；
2. **压缩预算再分配**：植入事实保留 6→58/120（summary-only、唯一 token；旧的 25%→56% 是 all-message 子串口径，已作废）；下一步把「长段落约束」纳入同一预算模型；
3. **回溯 100% 的可证边界**：D1 已把「回滚后请求等价」变成判据；下一步是文件快照 + 跨版本回放；
4. **引用检查的验证证据**：write+shell+测试通过场景仍会被判 `unverified`（保守），需产品裁决后才改；
5. **广度结论**：不再新增「单件能力」；性价比最高的是**测量→选择→再测量**（评测/预算/暴露/压缩），
   而不是再加功能面。这是本项目当前「所需要的深度」：可复现的度量与不变量，而不是更多代码。
