# 自研调研：内核效率与内存（M8 底稿）

> **性质**：M8（效率与内存收口）的调研底稿——先测量、后优化；每个结论有可复现的数字，
> 每个优化项有判据。静态分析的直觉只负责提出候选，**实测负责定优先级**：测不出显著差异的项不做。
> **复现**：`npm run bench`（= build + `node --expose-gc scripts/bench/run.mjs`；`--out <file>` 落盘 JSON，不入库）。
> **基线环境**：win32-x64 / node v22.20.0 / 2026-11-06。

## 1. 方法

五探针、零第三方依赖（`node:perf_hooks` + `--expose-gc`），测量对象是 **dist 产物**（测发布物而非源码）：

| 探针 | 测什么 | 为什么这样测 |
| ---- | ------ | ------------ |
| `eventLogAll` | `AppendOnlyEventLog.all()` 全量浅拷贝（6000 事件 × 100 次） | P0 候选的隔离量化：每步经 `allEvents()` 被消费 5+ 次 |
| `headFingerprint` | `ContextCompactor.headFingerprint` 稳态成本（400 消息，⅓ 带 toolCalls） | P1 候选：查 WeakMap **之前**无条件重序列化 toolCalls |
| `schemaStringify` | 工具 schema 每步双序列化（30 工具 × 2 次 × 200 轮） | P1 候选；plan 模式默认开（`OMNI_TOOL_EXPOSURE` 非 `off` 即 plan），在默认路径上 |
| `e2ePerStep` | 150 步完整会话（脚本化模型 + 纯进程内回声工具），**归因矩阵** | 用运维旋钮逐项关闭子系统：`OMNI_REPO_MAP=0` / `OMNI_TOOL_EXPOSURE=off` / `OMNI_CONTEXT_WINDOW` 调大（压缩不触发） |
| `e2eRetention` | 同会话每 200 事件三次 GC 取最小采样 heapUsed，报**会话中段滞留比**（JSON 字段 `midSessionRatio`）与任务后残留 | 内存滞留的量化口径。两次仪器修正：① 首跑弃用（`CorpusIndexCache` 模块级单例在首跑建全仓索引 ~2MB，会把缓存基础设施错记进单会话滞留）；② 指标取**会话进行中**的采样差而非任务结束差（会话对象任务后正常释放，事后量只能量到残留） |

两个测量设计要点（都是首轮跑错后修正的）：

- **冷热分离**：`CorpusIndexCache` 是模块级单例（TTL 10min），首个会话付全仓冷索引、后续全热。
  每个归因变体跑两轮报 cold/warm，否则首个变体独自吞下一次性成本，归因全错。
- **公开旋钮而非测试后门**：归因用的三个 env 都是运维口径（agent.ts / toolExposurePlanner /
  agentCompactor 的既有行为），基准测的就是真实部署路径。

## 2. 基线

| 指标 | 值 | 备注 |
| ---- | ---- | ---- |
| `eventLogAll` | **0.0146 ms/次**（6000 事件），≈4.1×10⁸ 事件/s | 拷贝本身极快；成本 = 每步 5+ 次 × O(n)，随会话长度线性放大 |
| `headFingerprint` | **1.3548 ms/轮**（400 消息） | 稳态上界：每步 `compact()` 对整个压缩前缀重指纹 |
| `schemaStringify` | **0.6415 ms/轮**（30 工具 × 2） | 默认路径（plan 模式默认开）的每步成本上界 |
| e2e full **冷** | **20.49 ms/步**（150 步共 3.07s，一次性） | 全仓语料冷索引（walk + 解析 + SHA-1 + 倒排），热缓存 10min TTL |
| e2e full **热** | **1.08 ms/步** | 稳态总成本 |
| ─ noRepoMap 热 | 0.94 ms/步 | Δ ≈ **0.14 ms/步**（repo-map 查询派生 + 语料检索） |
| ─ noPlan 热 | 0.80 ms/步 | Δ ≈ **0.28 ms/步**（工具暴露规划 + schema 预算） |
| ─ noCompaction 热 | 1.01 ms/步 | Δ ≈ **0.07 ms/步**（压缩 + 指纹 + 前缀复用） |
| e2e retention（口径修正前） | ~~滞留 1.47 MB / 转录 0.29 MB ≈ 5.1×~~ **仪器污染，作废** | 首跑把全仓语料索引（~2MB，模块级单例）错记进单会话滞留 |
| e2e retention（加固后：400 步 × 3 次取中位） | 会话中段滞留 **1.59 MB / 转录 0.78 MB ≈ 2.04×**；任务后残留 0.09 MB | 采样点 200/400/600/800 事件：78.10 / 78.48 / 78.84 / 79.20 MB（基线 77.61） |

热稳态分解（口径：各变体 warm 与 full warm 的差）：**core ≈ 0.6 + 工具规划 0.28 + repo-map 0.14 + 压缩 0.07 ≈ 1.09 ms/步**，与 full warm 实测 1.08 吻合。内核主管线本身不慢——
历届优化（WeakMap 缓存、倒排 BM25、有界 LRU、让出事件循环）已经把稳态压到毫秒以下。

## 3. 静态分析 vs 实测（诚实记录）

调研的价值就在这节——静态严重级 ≠ 实测影响：

| 静态结论 | 实测裁决 |
| -------- | -------- |
| `all()` 全量拷贝定「高」危 | **降级**。6000 事件 14.6µs/次 × 5 次/步 ≈ 73µs/步，占热稳态 <7%；450 事件会话仅 ~5µs/步。仍值得做（一行改动、超长会话线性放大、分配 churn 加重 GC），但不再是头号项 |
| 转录多副本 4-6 份（内存） | **修正两次，最终证伪大半**。① 最初实测 5.1× 是**仪器污染**：首跑把全仓语料索引（`CorpusIndexCache` 模块级单例，~2MB）错记进单会话滞留；② 口径加固（400 步 × 3 次中位 + 首跑弃用 + 会话中段采样）后真值 **2.04×** = 事件日志 1× + `serializedMessages` WeakMap（前缀复用测量的既有对价）~1×。静态的「4-6 份」高估了：压缩让模型上下文有界，两套 TokenEstimator 缓存栈实际只缓存窗口级消息而非全转录；投影缓存的 `[...events]`/`[...messages]` 与 `lastSerialized` 都是引用数组（零滞留），砍掉它们是零收益假优化，不碰。真实可去的仅**双 TokenEstimator 栈**（收益实测≈噪声，见 §5；保留理由：消两套并行缓存的冗余 + 原生下沉单一事实源） |
| 工具 schema 双序列化 | **比静态判断更重要**。plan 模式默认开启 ⇒ 0.64 ms/步上界在**默认路径**，占热稳态 ~26%，是单项最大头 |
| （静态没提的） | **冷索引 3.07s 一次性成本**是全程最大单项；首步/进程重启后的第一个会话都付全款。对应 `corpusIndexCache.contentHashes` 同步重读+SHA-1（无 watcher 平台阻塞请求路径 1-2.4s）——列入 P3 |

## 4. 结论：按实测排序的工作项

| 序 | 工作项 | 目标 | 判据 |
| -- | ------ | ---- | ---- |
| P2 | TokenEstimator 单例共享：`StepRunner` 的容量分解器注入 `deps.compactor.estimatorOf()`，消掉与压缩路径并行的第二套缓存栈 | 内存收益实测≈噪声（§5）；保留理由：消两套并行缓存栈的冗余 + 原生下沉单一事实源 | `m8-memory-multipliers` |
| P1 | 每步序列化短路：压缩游标引用相等短路；`headFingerprint` 的 toolCalls 序列化挪进 WeakMap miss 分支（toolCalls 数组身份键二级缓存）；工具 schema 序列化 WeakMap 化（复用 `contextCompactor` 既有模式） | `schemaStringify` 0.64 → ≈0 ms/轮；`headFingerprint` 稳态大幅下降 | `m8-serialization-shortcircuit` || P0 | `AppendOnlyEventLog` 失效即重建快照（append/hydrate/rewind 失效），内部读路径切快照 | 每步 O(n) 拷贝 → O(1) 引用返回 | `m8-eventlog-snapshot` |
| P3 | 视 P1/P2 落地后复测取舍（裁决见下） | 复测数据说话 | 不设独立判据，随 M8 收口回填 |

**P3 取舍结论（M8 收口时逐项裁决——全部不做，理由如实记录）**：

- **冷索引分片让出事件循环**（`corpusIndexCache.contentHashes` TTL 重扫同步 1-2.4s）：
  基准探针未隔离「TTL 过期停顿」形态（e2e 冷数字是首建索引，属任何索引方案的固有成本）；
  无隔离测量就不动缓存状态机（改动面大、回归风险中）。
- **`charsOf` 单遍化**：三遍全量扫描在热稳态 ~0.7 ms/步的核心占比 <2%，低于测量噪声。
- **`measurePrefixReuse` 日志级门控**：`serializedLength` 与公共前缀比较走**同批字符串
  对象**的指针相等快路径，微秒级；且 `prefixReuseOfParts` 本身是快照特性的开销，非纯日志浪费。
- **`ProvenanceTracker` 增量化**：仅 `OMNI_PROVENANCE_GUARD` 开启时付 O(events)/批，默认
  部署零影响，无默认路径证据。
- **MCP `dispatchAll` 批内并行**：仅批量 JSON-RPC 客户端受益；探针不覆盖 MCP 批形态，
  响应顺序语义有回归风险——无测量不动。

**明确不做**（本仓「不做」纪律）：不改 `LoopGuard` 检测语义；不动 evolution 层（2026-11-03 创世提案 §9 已裁为研究课题，提案已归档）；
不增公开面；不改事件审计语义（快照必须只读、可失效）；不动 vendored 消费方（重新 vendor 归 M7 后续）。

## 5. 前后对照

> 每项优化落地后回填一行；数字来自同一台机器同一命令（`npm run bench`），环境见文首。
> 滞留比口径 2026-11-06 加固（400 步 × 3 次中位 + 首跑弃用 + 会话中段采样），加固前后的数字不可比。

| 项 | 指标 | 基线 | 之后 | commit |
| -- | ---- | ---- | ---- | ------ |
| （基线） | e2e full 热稳态 | 1.08 ms/步 | — | f644760 |
| （基线，口径加固后） | 会话中段滞留比 | 2.04×（1.59 MB / 0.78 MB） | — | 62375f4 |
| （基线） | `headFingerprint` 稳态 | 1.3548 ms/轮 | — | f644760 |
| （基线） | `schemaStringify` | 0.6415 ms/轮 | — | f644760 |
| （基线） | `eventLogAll` | 0.0146 ms/次 | — | f644760 |
| P2 TokenEstimator 单例共享 | 会话中段滞留比 | 2.04× | 2.01×（≈噪声；保留理由：消双缓存栈冗余 + 原生下沉单一事实源，原生口径不再分叉） | 436c9f0 |
| P1 序列化短路（指纹） | `headFingerprint` 稳态 | 1.3548 ms/轮 | **0.0952 ms/轮（14.2×）** | （本项 commit） |
| P1 序列化短路（schema） | `schemaStringify`（真实路径 `schemaTextOf`） | 0.6415 ms/轮（旧探针为裸 stringify 上界代理，同日改为测真实路径） | **0.0047 ms/轮（137×）** | （本项 commit） |
| P1+P2 累计 | e2e full 热稳态 | 1.08 ms/步 | **0.74–0.86 ms/步（−20~−31%，运行间噪声 ±0.1）** | — |
| P0 事件日志快照 | 事件日志读路径（6000 事件稳态） | 0.0146 ms/次（全量浅拷贝） | **0.00005 ms/次（226×）**；e2e 变化在噪声带内（450 事件会话本就占比 <7%，与 §3 降级判断一致） | （本项 commit） |
