# M47：AAT 共形决策自证（Conformal Decision Evidence）

> **性质**：需求与设计文档（承接 [RESEARCH-2026-11E.md](RESEARCH-2026-11E.md) 的 R5 留项）。
> **时点**：2026-11-11；基线 `0.1.0-alpha.16`。
> **范围**：把 M45 校准放行的证据写进 AAT，并让收证方**不运行内核**即可在导出包内
> 重算三类摘要、单类阈值与风险分。不改变门禁语义，不新增顶层公开面。
> **判据**：`tests/unit/conformalAat.test.ts`（7 例）+
> `tests/property/conformalAat.property.test.ts`（2 属性）+
> `tests/contract/conformalAatWiring.test.ts`（一次接入）。

---

## 0. 一页结论

M45 能按共形风险控制自动放行审批升级，并把「风险分 / 阈值 / α / 校准集摘要」写进
结构化日志。但日志不是审计包：收证方拿到 `exportAat` 的包，无法回答「这条放行当时用的
校准集是什么、阈值算得对不对、riskScore 是不是用记录里的输入算出来的」。11E R5 因此把
AAT 决策字段扩展留给后续里程碑。

M47 补上这一层，并**同时关掉三个此前只能如实记账的边界**：

1. **校准单元出审计链**：单元走 `calibration_units` sidecar 会话事件（首个全量 + 后续
   按类增量）。审计链只留小快照元数据（摘要/阈值/计数/快照 id）。这样
   `AuditRecorder.fromSink` 的每回合重算成本与校准集大小解耦，事件体积
   O(基线 + 观测数)，而不是 O(放行次数 × 单元数)。
2. **riskScore 可重算**：decision.conformal 记录风险特征向量
   （toolName / argKeys / intentKind / intentRisk / mutating）与**风险模型摘要**；
   复核器用同一 `ToolRiskScorer.scoreOf` 重算并比对，不再只做「记录内算术一致」。
3. **全类摘要可重算**：sidecar 携带三类单元；复核器按固定类序重算
   `globalDigest`，与快照/决策比对。`calibration_digest` 不再是不可复算的元数据。

**一句话**：M45 说「这次放行有统计保证」；M47 让这句话**在离线包内可逐位复算**。

---

## 1. 缺口与目标

| 现状（M45） | 后果 | M47 处置 |
| --- | --- | --- |
| 放行证据只是结构化日志 | 日志可轮转；AAT 包内没有证据 | decision.conformal + 快照元数据 |
| 校准单元内联进审计记录 | 每回合 `fromSink` 重算大数组；长会话 O(回合×单元) | 单元走 sidecar；链只留元数据 |
| 只有 `parameters_hash`，无 args | `riskScore` 只能信记录值 | 记录风险特征向量 + 权重模型摘要，复核器重算 |
| 全类 `calibrationDigest` 不可复算 | 只能当元数据，无法核对 | sidecar 带三类单元，重算全类摘要 |
| `AatExporter.verify` 只做链/字段/时序 | 篡改阈值/风险分仍「结构完好」 | `ConformalAatVerifier` 语义复核 |

目标：**AAT 包自足**。给定 `aat.json`，离线复核器可以：

- 按 `base_snapshot_id` 还原每个快照的三类完整单元；
- 重算单类摘要、全类摘要、单类阈值；
- 用记录内风险特征重算 `riskScore`，并核对权重模型摘要；
- 确认 `riskScore < threshold`、决策字段与快照一致。

---

## 2. 需求（逐条验收）

| # | 需求 | 验收判据（机检） |
| --- | --- | --- |
| R1 | 决策证据字段 | `AuditDecisionRecord.conformal` 含 `alpha/threshold/riskScore/effectClass/calibrationDigest/classDigest/calibrationSnapshotId/unitCount/riskFeatures/riskModelDigest`；AAT 逐字段投影 |
| R2 | 单元 sidecar | 放行时先写 `calibration_units`：首个快照 `mode=full`（三类全量），后续 `mode=delta`（按类追加，带 `baseSnapshotId`）；审计链快照记录**不含**单元 |
| R3 | 快照元数据 | 链上 `calibration_snapshot` 含 `snapshotId/effectClass/alpha/minCalibration/unitCount/digest/globalDigest/threshold`；快照 id = `SHA-256(JCS({effectClass, alpha, minCalibration, units, globalDigest}))` |
| R4 | 三类摘要可重算 | 复核器从 sidecar 还原 `unitsByClass`，重算单类/全类摘要；不符报 `CONFORMAL_DIGEST_MISMATCH` |
| R5 | 阈值可重算 | 复核器用 `ConformalRiskCalibrator.threshold(classUnits, alpha, minCalibration)` 重算并与快照/决策比对；`riskScore >= threshold` 报 `CONFORMAL_RISK_ABOVE_THRESHOLD` |
| R6 | 风险分可重算 | 复核器用 `ToolRiskScorer.scoreOf(riskFeatures)` 重算；不符报 `CONFORMAL_RISK_SCORE_MISMATCH`；权重摘要不符报 `CONFORMAL_RISK_MODEL_MISMATCH` |
| R7 | 篡改可检出 | 改单元/类摘要/全类摘要/阈值/α/风险分/风险特征/模型摘要/删快照各有问题码；属性测试随机篡改至少命中一条 |
| R8 | 默认面不变 | `calibratedAutonomy.enabled=false`：无 sidecar、无快照、无 conformal；`auditRecords=false`：不写新记录 |
| R9 | 空间有界 | 单类单元 ≤ `DEFAULT_MAX_UNITS_PER_CLASS × 16`（外部复核）；单包单元总量 ≤ 1,000,000；单包单元事件 ≤ 16,384；sidecar 增量总字节 O(基线 + 观测数) |
| R10 | 导出 fail-closed | `exportAat` 同时跑结构复核与共形复核，任一失败不落盘 |
| R11 | 纪律 | 禁 `function`、修饰符全显式、`Shape` 组合子校验、无顶层公开面增量、每项一 commit |

---

## 3. 设计图

```text
ToolGate.denialReason
  └─ approvals.decide({ sessionId, callId, toolName, target, args })
       └─ CalibratedApprovalPort.decide
            ├─ riskScore   = ToolRiskScorer.score(features)
            ├─ effectClass = ContextTaint.effectClassOf(call)
            ├─ calibrated  = calibrator.thresholdFor(effectClass)
            ├─ calibrated && riskScore < threshold ?
            │    ├─ unitsByClass  = calibrator.unitsSnapshot()        （三类）
            │    ├─ riskFeatures  = ToolRiskScorer.featuresOf(request)
            │    ├─ riskModelDigest = ToolRiskScorer.modelDigest()
            │    └─ evidence → pending(sessionId, callId) → allow
            └─ 其余 → inner.decide(request)

StepToolExecutor.recordDecision
  ├─ snapshotId = SHA-256(JCS({effectClass, alpha, minCalibration,
  │                              unitsByClass[effectClass], globalDigest}))
  ├─ ① recorder.calibrationUnits(journal.plan(sessionId, snapshotId, unitsByClass))
  │      full:  { unitsByClass }
  │      delta: { baseSnapshotId, appendedByClass }   ← 前缀追加；淘汰/重置退回 full
  ├─ ② audit.append(calibration_snapshot（小元数据）)
  └─ ③ audit.append(decision + conformal{..., riskFeatures, riskModelDigest})

AAT 导出
  calibration_units  → lifecycle(event=calibration_units, full/delta)
  calibration_snapshot → lifecycle(event=calibration_snapshot, 元数据)
  decision(+conformal) → decision(action_detail.conformal)

ConformalAatVerifier
  1) 按 baseSnapshotId 还原 unitsByClass（full/delta）
  2) classDigest / globalDigest / threshold 重算
  3) riskScore = ToolRiskScorer.scoreOf(riskFeatures)；模型摘要比对
  4) riskScore < threshold；决策字段 == 快照
```

---

## 4. 数据结构

### 4.1 单元 sidecar（`contracts/ports/receipts/calibrationUnits.ts`）

```ts
type CalibrationUnitsByClass =
  Readonly<Record<'READ_ONLY' | 'STATE_MUTATING' | 'PRIVILEGED_ACTUATE',
                  readonly CalibrationUnit[]>>;

// 首个快照 / 淘汰后退回
interface CalibrationUnitsFullEvidence {
  snapshotId: string;
  baseSnapshotId: null;
  mode: 'full';
  unitsByClass: CalibrationUnitsByClass;
}

// 后续快照：只写追加尾部
interface CalibrationUnitsDeltaEvidence {
  snapshotId: string;
  baseSnapshotId: string;
  mode: 'delta';
  appendedByClass: Partial<CalibrationUnitsByClass>;
}
```

**为什么增量安全**：`CalibrationUnitsJournal` 比较本会话上一版快照与当前三类单元；
每类当前单元都是上一版的**前缀**时，只写 `current.slice(previous.length)`。跨会话追加
也会体现在当前单元里，因此增量同样覆盖；一旦 FIFO 淘汰/重置导致前缀失败，退回 full。

### 4.2 审计快照记录（小元数据）

```ts
interface AuditCalibrationSnapshotRecord {
  kind: 'calibration_snapshot';
  at: string;
  snapshotId: string;
  effectClass: ToolEffectClass;
  alpha: number;
  minCalibration: number;
  unitCount: number;
  digest: string;        // 单类摘要
  globalDigest: string;  // 三类合并摘要（可重算）
  threshold: number;
}
```

### 4.3 决策共形块

```ts
interface ConformalDecisionRecord {
  alpha: number;
  threshold: number;
  riskScore: number;
  effectClass: ToolEffectClass;
  calibrationDigest: string;  // 全类
  classDigest: string;        // 单类
  calibrationSnapshotId: string;
  unitCount: number;
  riskFeatures: RiskFeatures; // toolName/argKeys/intentKind/intentRisk/mutating
  riskModelDigest: string;    // SHA-256(JCS(权重))
}
```

AAT 字段：`conformal.risk_features`（snake_case）+ `conformal.risk_model_digest`。
`RiskFeatures` 是 `ToolRiskScorer` 的**全部输入**；复核器用同一 `scoreOf` 重算。

### 4.4 快照 id

`snapshotId = SHA-256(JCS({effectClass, alpha, minCalibration, units, globalDigest}))`。
`globalDigest` 必须进 id：其他效果类吸收新单元时，全类摘要变化，旧快照不得复用。

---

## 5. 离线复核算法

`ConformalAatVerifier.verify(records)` 单遍扫描：

1. **`lifecycle(event=calibration_units)`**：
   - `full`：校验 `unitsByClass` 结构与范围，存入 `snapshotId → unitsByClass`；
   - `delta`：取 `baseSnapshotId` 的单元，按 `appendedByClass` 追加；base 缺失报
     `CONFORMAL_UNITS_MISSING`。
   - 单类/单包单元总量上限见 R9。
2. **`lifecycle(event=calibration_snapshot)`**：形状 + α/阈值/计数范围，存元数据。
3. **`decision(actionDetail.conformal)`**：
   - `evaluator_id=tool-gate+conformal`；
   - 形状；α/阈值/计数范围；
   - 风险特征 → `scoreOf` 重算 `riskScore`；模型摘要比对；
   - 快照元数据存在；单元存在；
   - `unitCount == classUnits.length`；
   - `digest == SHA-256(JCS(classUnits))`；
   - `globalDigest == SHA-256(JCS(三类按固定类序拼接))`；
   - `threshold == ConformalRiskCalibrator.threshold(classUnits, alpha, minCalibration)`；
   - 决策字段 == 快照；`riskScore < threshold`。

问题码：

```text
CONFORMAL_FIELD_INVALID
CONFORMAL_SNAPSHOT_MISSING
CONFORMAL_SNAPSHOT_MISMATCH
CONFORMAL_UNITS_MISSING
CONFORMAL_UNITS_INVALID
CONFORMAL_DIGEST_MISMATCH
CONFORMAL_THRESHOLD_MISMATCH
CONFORMAL_RISK_ABOVE_THRESHOLD
CONFORMAL_RISK_SCORE_MISMATCH
CONFORMAL_RISK_MODEL_MISMATCH
```

复核器**不做**链校验（`AatExporter.verify` 已做）；两者组合才是完整复核。

---

## 6. 诚实边界

- **保证不是逐调用正确**：M45 的边际联合率保证依赖可交换性；分布漂移/对抗构造仍可
  削弱保证（M45 已记账）。M47 只让「当时用了哪组单元、阈值/风险分算得对不对」可复算。
- **原始 args 不进 AAT**：记录的是 `ToolRiskScorer` 实际使用的特征向量，不是完整参数。
  这样既避免把文件正文/命令全文塞进审计包，又让风险分在**记录内可重算**；
  `requestDigest` 仍绑定原始 args，但离线复核器不持有 args，无法把特征向量反推回参数。
- **权重模型绑定**：`riskModelDigest` 是权重文件的摘要；权重变更后旧证据会报
  `CONFORMAL_RISK_MODEL_MISMATCH`（这是 fail-closed，不是静默通过）。离线复核方需使用
  同版本内核/权重。
- **sidecar 体积**：首个全量 + 每次观测的增量；总量随会话观测数线性增长，但不再随
  「放行次数 × 单元数」膨胀。单包上限（R9）防恶意放大。
- **跨会话校准集**：快照捕获的是放行瞬间的**真实三类单元**，包含其他会话的追加；
  因此单条决策可自证，但「为什么当时有这些单元」仍需回执/事件流（不在本里程碑）。
- **不证明**：用户 deny 一定是正确判卷；模型输出为真；签发方没有整体重写历史。

---

## 7. 验收

```powershell
npx vitest run tests/unit/conformalAat.test.ts tests/property/conformalAat.property.test.ts
npx vitest run tests/contract/conformalAatWiring.test.ts tests/unit/auditAat.test.ts tests/unit/calibratedAutonomy.test.ts
npm run verify
```

| 证据 | 文件 |
| --- | --- |
| 全量/增量 sidecar、三类摘要、阈值、风险分、篡改/畸形/上限 | `tests/unit/conformalAat.test.ts`（7 例） |
| 随机校准集重算与篡改 | `tests/property/conformalAat.property.test.ts`（2 属性） |
| 一次接入导出重算 | `tests/contract/conformalAatWiring.test.ts` |
| 结构复核零回归 | `tests/unit/auditAat.test.ts` |
| M45 数学/行为回归 | `tests/property/conformalRisk.property.test.ts` + `tests/unit/calibratedAutonomy.test.ts` |
