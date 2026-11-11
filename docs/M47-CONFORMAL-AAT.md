# M47：AAT 共形决策自证（Conformal Decision Evidence）

> **性质**：需求与设计文档（承接 [RESEARCH-2026-11E.md](RESEARCH-2026-11E.md) 的 R5 留项）。
> **时点**：2026-11-11；基线 `0.1.0-alpha.16`，`npm run verify` 全绿。
> **范围**：把 M45 校准放行的证据写进 AAT 决策记录，并让收证方在**不运行内核**的情况下
> 用导出包内的校准单元重算阈值、复核放行一致性。不改变门禁语义，不新增公开面符号。
> **判据**：`tests/unit/conformalAat.test.ts` + `tests/property/conformalAat.property.test.ts`
> + `tests/contract/conformalAatWiring.test.ts`。

---

## 0. 一页结论

M45 已经能按共形风险控制自动放行审批升级，并且把「风险分 / 阈值 / α / 校准集摘要」写进
结构化日志。但日志不是审计证据：**收证方拿到 `exportAat` 的包，无法回答「这条放行决策
当时用的校准集是什么、阈值算得对不对」**。11E R5 因此把「AAT 决策记录的字段级扩展」
明确留给了后续里程碑。

M47 补上这一层，且只补证据、不放宽行为：

1. `decision` 审计记录新增可选 `conformal` 块（α / 阈值 / 风险分 / 效果类 /
   校准集摘要 / 每类摘要 / 快照 id / 单元数）。
2. 每次共形放行在决策记录**之前**追加一条 `calibration_snapshot` 审计记录，携带
   **该效果类的完整校准单元**（score + adverse）、`minCalibration` 与全类摘要。
   快照 id 由 `JCS({effectClass, alpha, minCalibration, units, globalDigest})` 的
   SHA-256 决定。
3. AAT 导出把快照投影为 `lifecycle` 记录（`event=calibration_snapshot`），
   `decision.action_detail.conformal` 引用快照 id。
4. `ConformalAatVerifier` 只用 AAT 记录即可：重算每类摘要、重算 τ̂、
   核对 `riskScore < τ̂`、核对决策与快照字段一致；任何一处篡改都报机读问题码。
5. 默认关闭面不变：`calibratedAutonomy.enabled=false` 时零新记录、零行为变化；
   `auditRecords=false` 时仍只有原结构化日志。

**一句话**：M45 说「这次放行有统计保证」；M47 让这句话**在离线包内可复算**。

---

## 1. 缺口与目标

| 现状 | 后果 |
| --- | --- |
| `approval.conformal.relaxed` 只是结构化日志 | 日志可被跳过/轮转；AAT 包内没有证据 |
| `decision` 记录只有门禁结果，没有「为什么没问人」 | 收证方看到 `allow`，无法区分策略放行与统计放行 |
| 校准集摘要是全类合并的 digest | 单类阈值无法从摘要重算；摘要也不携带单元 |
| `AatExporter.verify` 只做链/字段/时序 | 篡改 `threshold` 或 `riskScore` 仍是「结构完好」 |

目标：**AAT 包自足**。给定 `aat.json`，离线复核器可以：

- 找到决策引用的校准快照；
- 用快照里的单元重算该类阈值（与内核同一数学）；
- 确认 `riskScore < threshold`；
- 确认决策里的 α / 效果类 / 单元数 / 摘要与快照一致。

---

## 2. 需求（逐条验收）

| # | 需求 | 验收判据（机检） |
| --- | --- | --- |
| R1 | 决策证据字段 | 共形放行的 `AuditDecisionRecord.conformal` 含 `alpha/threshold/riskScore/effectClass/calibrationDigest/classDigest/calibrationSnapshotId/unitCount`；AAT `decision.action_detail.conformal` 逐字段投影 |
| R2 | 校准快照 | 放行时先写 `calibration_snapshot`（同效果类单元、`alpha`、`minCalibration`、`digest`、`globalDigest`、`threshold`、`snapshotId`），再写 decision；快照 id = `SHA-256(JCS({effectClass, alpha, minCalibration, units, globalDigest}))` |
| R3 | 离线重算 | `ConformalAatVerifier.verify(records)` 从快照单元重算阈值并与决策一致；`riskScore >= threshold` 报 `CONFORMAL_RISK_ABOVE_THRESHOLD` |
| R4 | 篡改可检出 | 改单元/改摘要/改阈值/改 α/删快照/改风险分各有独立问题码；属性测试随机篡改至少命中一条 |
| R5 | 默认面不变 | `enabled=false`：无 `calibration_snapshot`、无 `conformal`，既有 AAT/审计套件零回归；`auditRecords=false`：不写新记录 |
| R6 | 快照可缺省但如实 | `AatExporter.build(..., { includeCalibrationUnits: false })` 时快照不含单元，复核器报 `CONFORMAL_UNITS_MISSING`（不静默通过） |
| R7 | 导出 fail-closed | `exportAat` 同时跑结构复核与共形复核，任一失败即拒绝落盘（问题码进错误文案） |
| R8 | 空间有界 | 快照单元数 ≤ `AutonomyCalibrator.maxUnitsPerClass`（默认 4096）；文档写明单条快照的最坏体积 |
| R9 | 纪律 | 禁 `function`、修饰符全显式、形状守卫用 `Shape` 组合子、无顶层公开面增量、每项一 commit |

---

## 3. 设计图

```text
ToolGate.denialReason
  └─ approvals.decide({ sessionId, callId, toolName, target, args })
       └─ CalibratedApprovalPort.decide
            ├─ riskScore  = ToolRiskScorer.score(request)
            ├─ effectClass= ContextTaint.effectClassOf(call)
            ├─ calibrated = calibrator.thresholdFor(effectClass)
            ├─ calibrated && riskScore < threshold ?
            │    ├─ units          = calibrator.unitsOf(effectClass)
            │    ├─ classDigest    = calibrator.classDigestOf(effectClass)
            │    ├─ globalDigest   = calibrator.snapshot().digest
            │    ├─ evidence       = { ..., units, classDigest, globalDigest }
            │    ├─ pending.set(sessionId + callId, evidence)
            │    └─ return 'allow'          （不咨询内层审批）
            └─ 其余情形 → inner.decide(request)   （逐字节透传）

StepToolExecutor.runToolCall
  ├─ gated = await gateWithPairing(call, sessionId)
  ├─ evidence = conformalEvidence?.takeEvidence(sessionId, call.id)   （取走即删）
  ├─ recordDecision(call, gated.decision, requestDigest, token, evidence)
  │    ├─ evidence ? audit.append(calibration_snapshot)     ← 先
  │    ├─ evidence ? decision.conformal = { ... }           ← 后
  │    └─ audit.append(decision)
  └─ 执行 / 配对 / 观测（M45 路径不变）

AAT 导出
  audit.calibration_snapshot → lifecycle(event=calibration_snapshot, units)
  audit.decision(+conformal) → decision(conformal{...})
  ConformalAatVerifier:
    digest == SHA-256(JCS(units))
    threshold == ConformalRiskCalibrator.threshold(units, alpha, minCalibration)
    riskScore < threshold
    决策字段 == 快照字段
```

---

## 4. 数据结构

### 4.1 契约（`contracts/ports`）

```ts
// security/calibrationUnit.ts —— 校准单元（审计包与数学核心共用一份形状）
export interface CalibrationUnit {
  readonly score: number;      // [0,1]
  readonly adverse: 0 | 1;
}

// receipts/auditRecord.ts
export interface ConformalDecisionRecord {
  readonly alpha: number;
  readonly threshold: number;
  readonly riskScore: number;
  readonly effectClass: ToolEffectClass;
  readonly calibrationDigest: string;   // M45 全类合并摘要（日志连续性）
  readonly classDigest: string;         // 该类单元摘要（离线重算）
  readonly calibrationSnapshotId: string;
  readonly unitCount: number;
}

export interface AuditCalibrationSnapshotRecord {
  readonly kind: 'calibration_snapshot';
  readonly at: string;
  readonly snapshotId: string;
  readonly effectClass: ToolEffectClass;
  readonly alpha: number;
  readonly minCalibration: number;
  readonly units: readonly CalibrationUnit[];
  readonly digest: string;              // = SHA-256(JCS(units))
  readonly globalDigest: string;        // = AutonomyCalibrator.snapshot().digest
  readonly threshold: number;
}

AuditDecisionRecord.conformal?: ConformalDecisionRecord;
```

### 4.2 AAT 字段

```jsonc
// decision
"conformal": {
  "alpha": 0.02,
  "threshold": 0.45,
  "risk_score": 0.18,
  "effect_class": "STATE_MUTATING",
  "calibration_digest": "sha256-…",   // 全类
  "class_digest": "sha256-…",         // 该类
  "calibration_snapshot_id": "sha256-…",
  "unit_count": 120
}

// lifecycle: calibration_snapshot
"event": "calibration_snapshot",
"snapshot_id": "sha256-…",
"effect_class": "STATE_MUTATING",
"alpha": 0.02,
"min_calibration": 30,
"digest": "sha256-…",
"global_digest": "sha256-…",
"threshold": 0.45,
"unit_count": 120,
"units": [{ "score": 0.1, "adverse": 0 }, …]
```

> 命名口径：`calibration_digest` 沿用 M45 日志的**全类**摘要；`class_digest` 是
> 可重算的**单类**摘要。两者都写，收证方不需要猜。

---

## 5. 离线复核算法

`ConformalAatVerifier.verify(records)` 单遍扫描：

1. 遇到 `lifecycle(event=calibration_snapshot)`：用 `Shape` 守卫形状 → 语义检查
   `0<alpha<1`、`0≤threshold≤1`、`units.length==unit_count`、
   `digest==SHA-256(JCS(units))`、
   `threshold==ConformalRiskCalibrator.threshold(units, alpha, minCalibration).threshold`
   → 存入 `snapshotId → snapshot`。
2. 遇到 `decision(actionDetail.conformal)`：
   - 形状 + 范围；解析 `calibration_snapshot_id`；
   - 快照必须**先于**决策出现（链序）；
   - effectClass / alpha / unitCount / classDigest / calibrationDigest 与快照一致；
   - `riskScore < threshold`；
   - 用快照单元重算的阈值 == 决策阈值。
3. 输出 `{ ok, problems, checkedDecisions, snapshots }`；问题码：

```text
CONFORMAL_FIELD_INVALID
CONFORMAL_SNAPSHOT_MISSING
CONFORMAL_SNAPSHOT_MISMATCH
CONFORMAL_UNITS_MISSING
CONFORMAL_UNITS_INVALID
CONFORMAL_DIGEST_MISMATCH
CONFORMAL_THRESHOLD_MISMATCH
CONFORMAL_RISK_ABOVE_THRESHOLD
```

复核器**不做**链校验（`AatExporter.verify` 已做）；两者组合才是完整复核。

---

## 6. 诚实边界

- **快照是证据，不是保证本身**：保证仍来自 M45 的可交换性前提；M47 只让「当时用了哪组
  单元、阈值算得对不对」可离线复算。分布漂移 / 对抗性构造仍可削弱保证（M45 已记账）。
- **全类摘要 vs 单类摘要**：`calibrationDigest` 覆盖三类合并的校准集，跨类重算需要三类
  快照；M47 决策只要求单类可重算，因此以 `classDigest` + 单类快照为准。
  `calibrationDigest` / `globalDigest` 保留为 M45 日志连续性元数据，复核器不重算它们。
- **`evaluator_id` 口径**：共形放行的 decision 记为 `tool-gate+conformal`（审批层由共形
  装饰器放行、最终结果仍由门禁链决定）；复核器要求该标签与 `conformal` 块同时存在或同时缺失。
- **跨会话校准集**：M45 校准器是进程级共享的；快照捕获的是放行瞬间的**真实单元集**，
  因此单条决策可自证，但「为什么当时有这些单元」仍需回执/事件流（不在本里程碑）。
- **体积**：单条快照最坏 = `maxUnitsPerClass`（默认 4096）× 每个单元的 JCS 体积；
  放行频率高时审计链会变长。`includeCalibrationUnits=false` 只适用于直接
  `AatExporter.build` 的结构导出（复核器会如实报 `CONFORMAL_UNITS_MISSING`）；
  `exportAat` 恒携带单元并跑语义复核，不接受摘要模式。
- **每回合链重建**：`StepToolExecutor` 每回合 `AuditRecorder.fromSink` 重算既有审计链；
  快照越大、条数越多，长会话的每回合开销越高。M47 先保证**单快照有界**（4096 单元），
  会话级总字节/内容寻址 sidecar 是后续优化项（不在本里程碑伪装已解）。
- **不证明**：用户 deny 一定是正确判卷；模型输出为真；签发方没有整体重写历史。
- **`riskScore` 不可重算**：AAT 只有 `parameters_hash`、没有完整 args，复核器只能验证
  「记录里的 riskScore < threshold」，**不能**从 args 重算风险分；把 riskScore 改低到阈值
  以下只能靠链哈希/外部签名发现，不是本复核器的能力。

---

## 7. 验收

```powershell
npx vitest run tests/unit/conformalAat.test.ts tests/property/conformalAat.property.test.ts
npx vitest run tests/contract/conformalAatWiring.test.ts tests/unit/auditAat.test.ts tests/unit/calibratedAutonomy.test.ts
npm run verify
```

判据落点：

| 证据 | 文件 |
| --- | --- |
| 快照/决策字段 + 离线重算 | `tests/unit/conformalAat.test.ts` |
| 随机单元集重算与篡改 | `tests/property/conformalAat.property.test.ts` |
| 组合根 → 门禁 → AAT 接线 | `tests/contract/conformalAatWiring.test.ts` |
| 结构复核零回归 | `tests/unit/auditAat.test.ts` |
| M45 行为不变 | `tests/unit/calibratedAutonomy.test.ts` |
