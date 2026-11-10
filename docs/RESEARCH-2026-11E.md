# 2026-11 调研底稿 E：校准自主性与严格误差界（数学/科学/AGI 前沿 → 内核能力升级）

> **性质**：调研底稿 + 功能草稿 + 设计图 + 需求文档（按用户流程：调研 → 草稿 → 设计图 → 最终形态 → 需求）。
> 候选里程碑须先经实现验证，才进 [ROADMAP.md](ROADMAP.md) 的状态账（M45/M46 编号预占）。
> **时点**：2026-11-10；工作树 `0.1.0-alpha.16`（基线 `npm run verify` 全绿）。
> **方法**：外部文献调研（2025–2026 会议/预印本/中间件）+ 仓库实测（门禁链路 / MATH.md 诚实边界 / evolution 域现状）。
> **证据等级**：`[文献]` 学术论文/会议；`[行业]` 部署中间件/报告；`[实测]` 本仓可复现；`[推断]` 基于以上证据的判断。

---

## 0. 一页结论

本内核的可验证执行底座（回执链 / Merkle / AAT / CTA / 委托链）在 2026 年的标准窗口里已经站在了正确位置
（[RESEARCH-2026-11D.md](RESEARCH-2026-11D.md) 已论证）。本轮调研回答的问题是：**下一步把哪两个「能力」向前推，
而不是堆功能？** 结论：

1. **决策域**：门禁/审批目前是**静态策略**（规则 + 人工审批 + fail-closed）。2025–2026 的前沿是
   **校准自主性（calibrated autonomy）**——用 **Conformal Risk Control（共形风险控制）** 给「自动放行」一个
   **分布无关的统计保证**：给定用户风险预算 α，自适应放行阈值 τ 满足
   E[新调用被放行后的不利结果率] ≤ α（可交换性假设下严格成立）。
   这与 Optro 调研的痛点（34% 组织执行过错误的 Agent 决策）正面相撞：市场要的不是「更严」也不是「更松」，
   而是「**松到哪个程度是被数学保证的**」。本仓独有的点是：**校准数据来自回执链、阈值进 AAT 决策记录、
   统计保证本身离线可复核**——竞品即使抄走算法，也抄不走「保证可审计」。
2. **观测域**：`quantileSketch.ts` 自述是 GK 工程变体，实测最坏秩误差 ≈0.07n/0.18n（ε=0.05），
   **不声称严格 ε·n 界**（[MATH.md](MATH.md) 诚实边界在案）。这是文档化的恢复路径：
   补全 Greenwald–Khanna **band 压缩全量实现**后，任意流的最坏秩误差 ≤ ε·n 由算法逐条保证，
   属性测试可对**对抗流**直接钉死。观测数字从「展示级近似」升级为「可证明界」。
3. 两者都不新增顶层符号、都不引入第三方依赖、都可直接进 `MATH.md` 覆盖矩阵与 AAT 证据链。
   **升级 = 决策能力的数学化 + 观测能力的严格化**，零功能堆叠。

---

## 1. 调研

### 1.1 决策域：从静态策略到校准自主

| 证据 | 内容 | 等级 |
| --- | --- | --- |
| Conformal Risk Control（Angelopoulos, Bates et al.） | 给单调损失下的阈值选择一个**分布无关**的边际风险保证：`τ̂ = 最小的 τ 使 (n/(n+1))·L̂(τ) + 1/(n+1) ≤ α` ⇒ 新样本损失期望 ≤ α（可交换性） | [文献] |
| Role-Stratified Conformal Risk Control for LLM Tool Calls（arXiv 2607.24343，2026-07） | **按角色/字段分层**的 per-field 风险预算：聚合保证不足以保护敏感面，分层阈值在可交换性下有正式 per-role 保证 | [文献] |
| RiskGate（2026 部署中间件） | 把共形风险控制做进「agent ↔ 工具」之间：certify / reject / probe / ask 四档；以任务为单位计数 | [行业] |
| Conformal Tail Risk Control（ICML 2025 poster） | 黑盒 LLM 的轻量校准层，目标尾部风险，可证保证 | [文献] |
| Optro 2026（417 位 GRC/审计负责人） | 34% 执行过错误 Agent 决策、30% 见过越界、46% 花更多时间复核 | [行业]（RESEARCH-2026-11D 已引） |
| 本仓门禁现状 | `ToolGate` = 审批（auto/rules）+ 沙箱 + 计划态 + RBAC + 监督否决，全静态；`escalation` 只有 ask/auto 两档 | [实测] |

**推断**：conformal 层是「审批自动化」的正确数学形状——它不发明新策略，只给**已有策略的放行边界**
一个可证的风险预算；且不需要训练、不需要模型调用、纯确定性计算（阶统计量），与全仓「确定性 + 可机检」
纪律同构。分层维度直接取本仓已有的**效果类**（`READ_ONLY / STATE_MUTATING / PRIVILEGED_ACTUATE`，
M33 CTA 已实现）——每类独立 α 预算，即 Role-Stratified 的可实现子集。

### 1.2 观测域：GK 草图的严格界

| 证据 | 内容 | 等级 |
| --- | --- | --- |
| Greenwald–Khanna（SIGMOD 2001） | 确定性 ε-近似分位数：有序元组 (v,g,Δ) + **band 压缩**，O(ε⁻¹·log(εn)) 空间，任意查询秩误差 ≤ ε·n | [文献] |
| Karnin 2016 / Gupta 2024 | GK 家族最优空间 O(1/ε)；KLL 更小但随机化——本仓纪律（确定性可复算）指向 GK 全量 | [文献] |
| 本仓现状 | `quantileSketch.ts` 头注自述「工程变体，最坏秩误差 ≈0.07n/0.18n，需严格界者替换为论文全量实现（含 band 压缩）」 | [实测] |

**推断**：这是仓库自己写下的欠账，补全它属于「能力严格化」：p95/p99 从「展示数字」变成
「带证明的界」，evolution 的覆盖率分桶、观测的延迟分位全部受益。合并（merge）随全量实现一并补上
（GK merge = 元组并集再压缩，界保持），解锁跨会话聚合。

### 1.3 科学侧（为什么这两个方向「对」）

- **元认知校准（cognitive science）**：人类操作员的可靠性来自「知道自己不知道」——校准是自主性安全的核心；
  conformal 方法把「校准」从启发式变成有保证的统计对象。
- **互补学习系统（CLS）理论**：记忆巩固需要「先经验、后泛化」两阶段；映射到本仓 = 先让审批策略积累
  校准数据（经验），再按预算放权（泛化）——conformal 校准正是这个「经验→可证泛化」的收敛器。
- **流式算法（theory）**：确定性 ε-近似是四十年沉淀的严格结果，选 GK 而非 KLL 是纪律选择
  （可复算、无随机性、可离线对拍）。

### 1.4 2026 AGI 计算方向的对齐检查

| 前沿方向 | 本轮是否采纳 | 理由 |
| --- | --- | --- |
| 校准自主 / 风险受控放行 | ✅ 采纳（M45） | 与「可验证执行基座」定位同向，且补上唯一缺的「统计保证」层 |
| 流式严格近似算法 | ✅ 采纳（M46） | 文档化欠账，闭环诚实边界 |
| 上下文退化四模式（CompactionBench 方向） | ⏸ 记账不做 | 本仓压缩 + 外溢 + 存档回退已覆盖信息保全（AUDIT-2026-11-10 §2.4）；再加度量属 eval 面扩张，非能力推进 |
| 自我进化 / RLVR | ⏸ 已有 | evolution 域（rlvrLoop / verifiableReward / cascadeReward / 晋升台账）已落地，无欠账 |
| 长时程记忆巩固（mem0/CLS 产品化） | ⏸ 不做 | 需要语义模型参与巩固决策，超出确定性内核边界；间隔重复 + 时间衰减已备 |
| witness 网络 / 公共透明日志 | ⏸ 维持不做 | RESEARCH-2026-11D §6.4 裁决不变 |

---

## 2. 功能草稿

### 2.1 M45 草稿：校准自主性（Conformal Risk Control 门禁层）

**一句话**：在审批端口前加一层**数学放行器**——当静态策略要求「升级人工」时，若该调用
（按效果类分层）的风险分 ≤ 该类的共形阈值 τ，则**自动放行**，并把「阈值 + 校准集摘要 + α」
写进 AAT 决策记录；保证：可交换性下，被自动放行调用的不利结果率 ≤ α。

**数学核心（全量公式，实现按此对拍）**：

- 校准单元 = 历史上**到达审批层**的工具调用 i，带二元结果 `adverse_i`（1 = 审批被拒 / 执行失败 /
  下游被策略拦截；0 = 成功完成）。
- 风险分 `r_i = RiskScorer(features_i) ∈ [0,1]`，特征全部可审计（效果类 / 写类 / 污点级 /
  委托深度 / 资源域数），权重来自 `defaults/*.json`。
- 阈值（per 效果类 c，独立校准集）：`τ̂_c = 最小的 τ ∈ Λ 使 (n/(n+1))·(1/n)·Σ_i adverse_i·1[r_i ≤ τ] + 1/(n+1) ≤ α_c`，
  其中 Λ = 该类校准分的有序网格 ∪ {+∞}。损失随 τ 单调不减，对 CRC 定理做镜像论证即得
  `E[adverse(新放行调用)] ≤ α_c`（可交换性下边际保证）。
- 放行判据：`r(新调用) ≤ τ̂_c` 且校准集 ≥ `minCalibration`（不足 → 不放行，退回原审批路径）。
- **硬保证（不因校准而放松的绝对面）**：沙箱拒绝、计划态拦截、provenance/CTA enforce、委托拒绝、
  显式规则 deny、提权沙箱 fail-closed——全部原样生效；conformal 层只作用于「审批升级」这一档。

**校准数据从哪来**：`AutonomyCalibrator` 增量吸收两类内核事实——`tool_result(ok=false)`（排除策略拒绝）
与审批 deny 事件（观察者模式已有）；排除 parse-error / 委托拒绝 / 取消（结构原因不算不利结果）。
校准集快照 = SHA-256(JCS(units))，随每条放行决策写入 AAT。

**配置**：`calibratedAutonomy: { enabled: false, alpha: { stateMutating: 0.02, privilegedActuate: 0.01 }, minCalibration: 30 }`
（出厂默认进 `defaults/`，`enabled` 缺省 false——放权是风险面，显式开启）。

**分层 α**（Role-Stratified 子集）：`READ_ONLY` 不进校准（只读不放权面）；`STATE_MUTATING` 与
`PRIVILEGED_ACTUATE` 各自独立 τ/α。

### 2.2 M46 草稿：GK 全量实现（严格 ε·n 界）

**一句话**：把 `quantileSketch.ts` 从「工程变体」升级为 Greenwald–Khanna 论文全量算法：
摆动余量插入（`Δ = g_后继 + Δ_后继 − 1`，`max(g+Δ) ≤ 2εn` 不变式恒成立）、摊销压缩
（右向左最大区间合并，合并条件 `g_j+…+g_i+Δ_i ≤ ⌊2εn⌋`）、严格查询（找最小 j 使
`r_max(v_j) > r+⌊εn⌋` 返回 `v_{j−1}`），并在 MATH.md 把「诚实边界」翻转为「已证明 + 属性钉死」。

**实施修正（2026-11-11，属性判据证伪 merge）**：原草稿含「跨草图 merge（界保持）」；
实现期属性判据证伪了拉链与加权重插两种做法（g 是秩空间记账而非样本数，值锚点 ≠
秩跨度边界——containment 必破，实测秩误差 60+ 秩）。按仓库诚实纪律，merge 不进能力面，
证伪过程记入 MATH.md §4 与实现头注，恢复路径 = 原始流重放或形式化并集算法。

**验收**：对单调 / 随机 / 对抗（先大后小、重复值、极端离群）流族，任意查询的**真实秩**
与请求秩差 ≤ ⌊ε·n⌋（对拍 = 全量排序逐秩），固定 seed 属性测试（3 属性）+ 2 万样本大流。

---

## 3. 规划设计图

### 3.1 M45 决策链路（改动点 ◆）

```text
模型 tool_call
  └─ StepToolExecutor.runToolCall
       ├─ parse-guard / provenance / delegation            （不变，绝对面）
       ├─ ToolGate.gate                                     （不变，绝对面）
       │    └─ ApprovalPort ◆ CalibratedApprovalPort（新，装饰器实现 ApprovalPort）
       │         ├─ off / 校准不足 / 硬拒绝类  → 透传内层端口（行为逐字节不变）
       │         └─ 可放行（r ≤ τ̂_class）     → 直接 allow
       │              └─ 观察者写 AAT：evaluatorId='conformal',
       │                 { alpha, threshold, calibrationDigest, riskScore, features }（新字段）
       ├─ StepAuthorizationGate（单次授权，不变）
       ├─ CTA / 资源锁 / pre 钩子 / 效果日志   （不变，绝对面）
       └─ 执行 → tool_result
            └─ ◆ AutonomyCalibrator.observe（新）：
                 ok=false（非策略拒绝）→ adverse=1 单元
                 ok=true / 审批 deny    → adverse=0 / 1 单元
                 （parse-error / 委托拒绝 / 取消 → 不入校准）
```

### 3.2 M45 组件与契约（声明式校验 + fail-closed）

```text
contracts/ports/security/
  calibrationConfig.ts        # shape schema（Shape.objectOf）：enabled/alpha{2 类}/minCalibration
kernel/security/
  conformalRiskCalibrator.ts  # 纯静态数学类：calibrate(units, alpha) → {threshold, digest}
                              #   fail-closed：n=0 / α∉(0,1) / 分数越界 → 问题码，不抛裸异常
  toolRiskScorer.ts           # 纯静态：features → [0,1]，权重查 defaults/kernel/riskScorer.json
  autonomyCalibrator.ts       # 有状态：observe(ok, denied) 增量吸收；snapshotOf() 快照+摘要
kernel/core/loop/
  stepCalibratedApproval.ts   # CalibratedApprovalPort：ApprovalPort 装饰器（唯一放行点）
config/
  calibratedAutonomyConfigValidator.ts  # configError 接线（同 interjection/ssrfPolicy 链路）
defaults/kernel/
  riskScorer.json             # 特征权重出厂值（无硬编码）
```

### 3.3 M46 数据结构

```text
kernel/util/quantileSketch.ts   # 全量 GK：insert/quantile/merge/compress(band)/rankBounds
tests/property/
  gkQuantile.property.test.ts   # 对抗流 × ε·n 界 × merge 界保持 × 确定性
```

---

## 4. 功能最终形态

**M45（对外形态）**：

```ts
// 宿主一次接入（OmniKernel.create 已装配；显式配置开启后生效）：
// omniharness.json / config：
//   "calibratedAutonomy": { "enabled": true, "alpha": { "stateMutating": 0.02, "privilegedActuate": 0.01 } }
// 运行时：
kernel.capabilities().securityPosture.calibratedAutonomy   // 'off' | 'on'（如实报告）
// AAT 决策记录新增（auditWiring 可断言）：
//   { evaluatorId: 'conformal', riskScore: 0.18, threshold: 0.21,
//     alpha: 0.02, calibrationDigest: 'sha256-…', effectClass: 'state-mutating' }
// 离线复核：exportAat 后，复核器用包内校准单元重算 τ̂ 并比对决策一致性 → 保证可审计
```

**M46（对外形态）**：`QuantileSketch` 头注从「诚实边界：工程变体」改为「严格 ε·n 界（band 压缩）」；
新增 `merge(other)`；MATH.md 覆盖矩阵该行「被机检的不变量」列新增「任意流最坏秩误差 ≤ ε·n（对拍）」。

**诚实边界（两件都要写死）**：
- M45：保证是**边际期望**（可交换性假设下），不是逐调用正确；分布漂移 / 对抗性构造可使其失效
  （漂移检测显式不做，记账）；校准集由内核事实构成，**不证明**「用户 deny 一定是正确判卷」；
  绝对面（沙箱/计划/污点/委托/规则 deny）永不放松。
- M46：ε·n 是**秩误差**界，不是数值误差界（浮点实现按值域敏感性实测）；merge 保持界但不保证
  合并后空间减半。

---

## 5. 需求文档（逐条验收判据）

### M45 校准自主性

| # | 需求 | 验收判据（机检） |
| --- | --- | --- |
| R1 | 数学核心正确 | 属性测试：随机可交换流上，MC 实测不利率 ≤ α（大样本护栏）+ τ̂ 公式与暴力对拍逐位一致 + τ̂ 随 α 单调不减 + n=0/越界 fail-closed 问题码 |
| R2 | 分层 α | 效果类独立校准集与独立 τ̂；互不串集（属性：改一类数据不影响另一类阈值） |
| R3 | 放行点唯一 | CalibratedApprovalPort 是唯一放行装饰器；off / 校准不足 / r > τ̂ 全部逐字节透传内层端口（既有审批套件零回归） |
| R4 | 绝对面不放松 | 沙箱拒绝 / plan 拦截 / provenance enforce / 委托拒绝 / 显式 deny 在 enabled=true 下行为不变（契约用例逐一钉死） |
| R5 | 证据链 | ~~AAT decision 字段扩展~~ → **实施修正**：v1 证据面 = 结构化日志（`approval.conformal.relaxed`：分数/阈值/α/类/校准摘要）+ ToolGate 既有 approval request/answer 审计事件 + **阈值可由回执链离线重算**（校准单元全部来自回执事实）；AAT decision 记录的字段级扩展留待 auditRecords 后续里程碑（需 per-session recorder 管道，与放权逻辑解耦） |
| R6 | 增量校准 | tool_result 失败（非策略拒绝）与审批 deny 按定义入集；parse-error/委托拒绝/取消不入集（单元判据） |
| R7 | 配置链 | defaults/*.json 出厂值 + validator + configFactory 透传 + configError 缺省 false（同 ssrfPolicy 链路模板）；非法 α/阈值 → 校验红灯 |
| R8 | 能力如实 | capabilities().securityPosture 报告 calibratedAutonomy 状态（off 缺省） |
| R9 | 不占公开面 | 新符号全走子路径/内部；api:check 60/60 不变；导出闭包按 M21 流程扩条目 |

### M46 GK 严格界

| # | 需求 | 验收判据 |
| --- | --- | --- |
| R10 | 严格界 | 三族流（单调/随机/对抗）任意查询秩误差 ≤ ε·n（对拍全量排序），固定 seed |
| R11 | merge 证伪入账 | ~~merge 界保持~~ → **证伪改判**：拉链/加权重插均被属性判据证伪（containment 必破），merge 不进能力面；证伪记录入 MATH.md §4 + 实现头注「合并」节；空间量级护栏（2 万样本 ≤2000 元组）替代 |
| R12 | 行为兼容 | 既有 quantileSketch 消费面（观测/evolution）行为不变（既有套件零回归）；头注与 MATH.md 同步翻转诚实边界 |

### 共同

| # | 需求 | 验收判据 |
| --- | --- | --- |
| R13 | 仓库纪律 | 禁 function / 修饰符全显式 / 声明式校验 / defaults 数据化 / 无顶层符号增量 |
| R14 | 全量门禁 | `npm run verify` 全绿 + plan:check 双向对账（M45/M46 翻账带证据） |
| R15 | 压力 | 压测套件覆盖：高频校准吸收（10⁵ 单元）增量性能有界、放行路径零额外分配热膨胀 |

---

## 6. 来源

**学术**：Angelopoulos & Bates *Conformal Risk Control*（2022/2024）；Vovk *Algorithmic Learning in a Random World*（2005，split conformal）；Role-Stratified CRC for LLM Tool Calls（arXiv 2607.24343，2026-07）；Conformal Tail Risk Control（ICML 2025）；Greenwald & Khanna *Space-Efficient Online Computation of Quantile Summaries*（SIGMOD 2001）；Karnin *Optimal Quantile Approximation in Streams*（2016）。
**行业**：RiskGate（conformal 门禁中间件）；Optro *Authority without oversight*（2026-10）；McKinsey *State of AI 2026*。
**仓库**：[MATH.md](MATH.md)（§2 矩阵 / §4 未覆盖）、[RESEARCH-2026-11D.md](RESEARCH-2026-11D.md)、[AUDIT-2026-11-10.md](AUDIT-2026-11-10.md)、`src/kernel/core/toolGate.ts` / `stepToolExecutor.ts`（门禁链实测）。

> **下一步**：先清偿 review 修复（并行进行中），随后按本需求文档实现 M45 → M46 → 判据 → 翻账 →
> 压测 → 验收。
