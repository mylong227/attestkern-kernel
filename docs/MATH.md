# 数学底座与不变量（M12）

> **一句话**：这里记录内核里**算法为什么成立**、**哪些性质被机检**、**哪些只是工程近似**。
> 机检：`tests/property/`（确定性属性测试，`npm test` 的一部分）。
> 架构侧：见 [ARCHITECTURE.md](ARCHITECTURE.md)；规划侧：见 [ROADMAP.md](ROADMAP.md)。

---

## 1. 口径（先说清楚「覆盖」不等于「证明」）

本仓的数学覆盖分三层，逐层如实标注：

| 层级 | 含义 | 本仓现状 |
| ---- | ---- | -------- |
| **L3 形式证明** | 机器检查的定理（Coq/TLA+/Lean） | ❌ 未做（单人 10h/周预算下不现实；见 [RESIDUAL.md](RESIDUAL.md) N4） |
| **L2 属性测试** | 对任意（带种子）输入断言代数性质 | ✅ `tests/property/`（17 文件：40 个 `property()` 属性 + 3 个循环式不变量，固定 seed） |
| **L1 示例判据** | 具体用例 + 边界 | ✅ 各 `tests/unit` / `tests/contract` |

**诚实边界**：

- 属性测试的「任意」是**确定性伪随机**（mulberry32 + 固定 seed），不是全称量化；
  它能抓住反例，不能证明不存在反例。
- 数值算法的稳定性/浮点误差**未被证明**；只钉单调性、可行性、确定性、最优性对拍。
- 复杂度是**设计口径**（写在模块注释），不是渐近分析的形式化结论。
- 外部依赖的语义（Node `crypto`、`zlib`、TSA）不在覆盖范围。

---

## 2. 覆盖矩阵

| 算法 / 结构 | 实现 | 被机检的不变量 | 属性判据 | 复杂度口径 |
| ----------- | ---- | -------------- | -------- | ---------- |
| JCS 规范化（RFC 8785） | `src/kernel/receipts/jcs.ts` | 幂等；键序无关；输出良构 JSON/UTF-8；数字口径 = `JSON.stringify` | `tests/property/jcs.property.test.ts` | O(n log k)（键排序） |
| 0/1 背包 | `src/kernel/util/budgetedKnapsack.ts` | 与暴力枚举**最优值逐位相同**；重量 ≤ 预算；下标合法去重；同输入同输出 | `tests/property/knapsack.property.test.ts` | O(n·B)，n·B>5e6 贪心回退 |
| UCB1 多臂老虎机 | `src/kernel/util/concurrency/ucb1Bandit.ts` | 冷启动每臂一次；奖励夹取 [0,1]；同序列同选择；统计自洽 | `tests/property/ucb1.property.test.ts` | O(arms) / 选择 |
| BM25（Okapi） | `src/kernel/search/bm25Index.ts` | 批量 = 逐篇；词频单调不减；`setDocument` 旧词不再命中；降序 + limit | `tests/property/bm25.property.test.ts` | O(Σ postings) / 查询（倒排） |
| 哈希链（SHA-256 / HMAC） | `src/kernel/util/hashChain.ts` | 确定性；任一输入变化即变；HMAC ≠ 裸哈希；同 key 可复算 | `tests/property/hashEventLog.property.test.ts` | O(len) |
| 事件日志（append-only） | `src/kernel/core/appendOnlyEventLog.ts` | 任意追加/回卷序列后仍是期望前缀；快照 = 全量；水合等价；越界回卷抛错 | `tests/property/hashEventLog.property.test.ts` | 追加 O(1)，快照重建 O(n) |
| SFQ 会话公平调度 | `src/kernel/util/concurrency/fairSessionScheduler.ts` | 等权会话服务量差额 ≤2；并发 ≤ limit；统计自洽；排队取消不占调度 | `tests/property/fairScheduler.property.test.ts` | 每调度 O(S) |
| TokenEstimator | `src/kernel/context/tokenEstimator.ts` | 追加字符单调不减；消息列表 = 逐条之和；消息开销恒定；缓存不改变结果 | `tests/property/tokenEstimator.property.test.ts` | O(len)，长文本 LRU |
| 覆盖率计量（RLVR） | `src/kernel/evolution/rewardCoverageMeter.ts` | samples/verified/coverage 自洽；轮次差分可加；探针异常归不可验证 | `tests/property/rewardCoverage.property.test.ts` | O(n) 统计 |
| 回执链并发 | `src/kernel/receipts/receiptChain.ts` | 异步 signer 下任意 N 并发 seq 连续、前驱成链；任意时刻摘要 = 链尾 | `tests/property/receiptsConcurrency.property.test.ts` | O(n) 串联 |
| 事件 Merkle / 执行证书 | `src/kernel/receipts/eventMerkle.ts` / `executionCertificate.ts` | 根对内容+顺序+条数敏感；每条事件包含证明可验；跨证书不可复用；篡改/删/换序/跨会话全部检出 | `tests/property/merkleCertificate.property.test.ts` | 建树 O(n)，证明 O(n)，验证 O(log n) |
| 执行图谱系 | `src/kernel/receipts/executionGraph.ts` | 节点证书自洽；委派边锚定父事件；单根/无环/单父；图签名 | `tests/property/executionGraph.property.test.ts` | O(n+e) |
| 选择性披露包 | `src/kernel/receipts/disclosurePack.ts` | 随机子集 roundtrip 必过且按升序最小披露；任一披露事件篡改必红；前缀恰裁到最大绑定条数（最小且充分），裁剪过短必红 | `tests/property/disclosurePack.property.test.ts` | 构建 O(n)，验证 O(k·log n) |
| GK 分位数草图 | `src/kernel/util/quantileSketch.ts` | 任意流（单调/随机/对抗/重复域）任意查询秩的真实秩误差 ≤ ε·n（对拍全量排序逐秩钉死）；同序列同输出；压缩真实生效（量级护栏） | `tests/property/gkQuantile.property.test.ts` | 插入摊销 O(1)+压缩，查询 O(|S|)，空间 O(ε⁻¹·log(εn)) |
| CRC 放行阈值 | `src/kernel/security/conformalRiskCalibrator.ts` | 阈值公式与暴力对拍逐位一致；α↑ ⇒ τ̂ 不减；可交换性 MC 实测联合不利率 ≤ α（数量级护栏）；非法输入/预算不可达 fail-closed | `tests/property/conformalRisk.property.test.ts` | 每次校准 O(n·|grid|)，记忆化后摊还 O(1) |

> 还有一批**契约级**确定性判据（不属于属性测试但同属数学性质）：
> 压缩同输入同字节（`tests/contract/compactionDeterminism.test.ts`）、
> 回执链线性/篡改检出（`receiptChain` / `receiptTamper` / `receiptSummary`）、
> 回放确定性（`replayDeterminism`）、公平调度（`fairSessionScheduler`）。

---

## 3. 为什么是这些不变量

### 3.1 规范化（JCS）

回执哈希建立在**规范化字节**上。若「语义相同」的 JSON 因键序不同产生不同字节，
收证方重算必然失败。JCS 的四条性质是它的全部承诺：幂等、键序无关、良构、数字口径
与 ECMAScript 一致。孤立代理项必须转义——裸写会产出非法 UTF-8，Node 编码器把它换成
`U+FFFD`，哈希与合规实现分叉。

### 3.2 选择（背包 / UCB1）

- 背包：贪心在「高价值但很贵」的项上会提前耗尽预算；0/1 DP 在当前规模
  （技能条数 ≤ 数十、预算 ≤ 1.2 万字符）可拿**精确最优**。属性测试用 n≤10 的暴力
  枚举当裁判，保证 DP 与回溯实现没有 off-by-one。
- UCB1：完整 regret 界（Auer et al., 2002）依赖奖励分布假设；本仓只承诺
  「冷启动公平、奖励夹取、确定性、记账自洽」。这是**可机检骨架**，不是 regret 证明。

### 3.3 检索（BM25）

倒排表优化不能改变打分：批量/逐篇等价 + 词频单调是「优化未改语义」的机械证据。
BM25 的 `idf` 单调性（df 越小 idf 越大）由公式直接给出，本仓未单独断言——
它属于「定义即证明」，再测只是重复公式。

### 3.4 顺序与持久化（哈希链 / 事件日志）

可审计的前提是「历史只能追加」。事件日志的 `rewindTo` 只允许向后截断；任意操作序列
后内容必须等于期望前缀。哈希链对输入敏感，保证篡改可检出（中间条目由后继绑定，
尾部由 M10 的签名摘要绑定）。

### 3.5 公平（SFQ）

`FairSessionScheduler` 的数学口径是 start-time fair queueing：
`finish(i,k)=start+1/w_i`，每次选最小 finish。理想流体近似下服务量按权重成比例；
实现用「每会话 FIFO + O(S) 扫描」保确定性。偏差界**未证明**；现有判据是
「等权会话服务量差额 ≤2 + 并发 ≤ limit + 取消语义」（`tests/property/fairScheduler.property.test.ts`）。

---

## 4. 明确未覆盖（以及为什么）

| 未覆盖 | 原因 / 后续路径 |
| ------ | --------------- |
| GK 草图跨草图 merge | 2026-11-11 属性判据**证伪**两种直觉做法（按值拉链：g 是秩空间记账非样本数，值锚点 ≠ 秩跨度边界，containment 必破；按 g 加权重插：把跨度内分布塞到锚点值，扭曲中间值真实秩）；保守并集造出 `g+Δ > 2εn` 宽元组同样破坏查询前提。正确路径 = 原始流重放或先证明再实现的形式化并集算法（见 `quantileSketch.ts` 头注「合并」节） |
| 形式化验证（TLA+/Coq） | 预算与收益不匹配；若出现外部合规要求，优先对「回执链 + 取消」做 TLA+ 模型 |
| regret 界 / 收敛率 | 需要分布假设与长期在线数据；属研究课题 |
| 浮点误差界 | BM25/嵌入的稳定性靠实测与回归，不做数值分析证明 |
| 多维/分数背包 | 当前规模不需要；引入前先证明收益 > 复杂度 |
| JCS 全称正确性 | RFC 向量 + 属性测试覆盖已足够；SMT/差分测试属后续 |
| 调度公平的严格偏差界 | 需要排队论建模；现有实现按 SFQ 口径 + 示例判据 |

---

## 5. 怎么加一条属性

1. 在 `tests/property/` 建 `*.property.test.ts`（会被 `npm test` 自动收集）；
2. 用固定 seed + 明确 trial 数：

```ts
import { property } from './harness.ts';

test('math.xxx：一句话不变量', () => {
  property('xxx 不变量', 0x5eed, 200, (random) => {
    // 生成输入 → 断言性质（失败信息自动带 seed/trial）
  });
});
```

3. 在本文 §2 覆盖矩阵加一行（说明**不变量**，不是「测了哪些用例」）；
4. 跑 `npm test` 与 `npm run verify`。

> 纪律：属性测试**不得依赖时间、网络、真实端口、真实子进程**；失败必须能靠
> `seed + trial` 逐位复现。阈值只做数量级护栏，不做精确数值断言。


