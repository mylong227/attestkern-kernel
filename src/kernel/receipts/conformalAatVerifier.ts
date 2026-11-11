/**
 * AAT 共形证据离线复核（M47）。
 *
 * ## 它能回答什么
 *
 * 给定 `exportAat` 产出的记录数组（含 `calibration_units` / `calibration_snapshot`
 * 生命周期记录），不运行内核即可回答：
 *
 *  1. 这条 `decision` 的共形放行引用了哪一组校准单元？
 *  2. 用这组单元按同一 CRC 公式重算，单类阈值/摘要与决策记录是否一致？
 *  3. 用三类单元重算，全类摘要是否与快照/决策一致？
 *  4. `riskScore` 是否等于用记录内风险特征 + 同一权重模型重算的结果？
 *  5. 决策的风险分是否严格低于阈值（即「本该放行」）？
 *
 * ## 为什么单元可以增量
 *
 * `calibration_units` 事件用「首个全量 + 后续按类追加」存储；本复核器按
 * `base_snapshot_id` 还原每个快照的三类完整单元。这样审计链不需要内联大数组，
 * 长会话的每回合链重算成本与校准集大小解耦，AAT 导出体积也随观测数线性增长。
 *
 * ## 与 `AatExporter.verify` 的分工
 *
 * `AatExporter.verify` 校验链、字段、时序（结构面）；本类只校验共形语义。
 * 两者都通过才是完整复核；本类**不做**链校验（避免第二份链实现）。
 *
 * ## fail-closed
 *
 * 形状不合法、快照/单元缺失、摘要/阈值/风险分/模型摘要不符、风险分越界、
 * 单元超限都报机读问题码；任何一条问题都使 `ok=false`，绝不静默通过。
 */
import type { AatRecord } from '../../contracts/ports/receipts/aat.ts';
import type {
  ConformalAatProblem,
  ConformalAatVerdict,
} from '../../contracts/ports/receipts/conformalAat.ts';
import type { CalibrationUnitsByClass } from '../../contracts/ports/receipts/calibrationUnits.ts';
import type { CalibrationUnit } from '../../contracts/ports/security/calibrationUnit.ts';
import type { ToolEffectClass } from '../../contracts/ports/security/contextTaint.ts';
import type { RiskFeatures } from '../../contracts/ports/security/toolIntent.ts';
import {
  TOOL_INTENT_KINDS,
  TOOL_INTENT_RISKS,
} from '../../contracts/ports/security/toolIntent.ts';
import { ConformalRiskCalibrator } from '../security/conformalRiskCalibrator.ts';
import { ConformalEvidenceBuilder } from '../security/conformalEvidenceBuilder.ts';
import { ToolRiskScorer } from '../security/toolRiskScorer.ts';
import {
  CALIBRATION_CLASSES,
  DEFAULT_MAX_UNITS_PER_CLASS,
} from '../security/autonomyCalibrator.ts';
import { Shape } from '../util/shapeGuard.ts';

/**
 * 单快照/单类单元硬上限（外部输入保护）。
 *
 * 内核出厂 `AutonomyCalibrator.maxUnitsPerClass = 4096`；这里留 16 倍余量，
 * 让自定义装配（更大窗口）仍可复核，同时挡住恶意 10⁷ 级数组。
 */
const MAX_EVIDENCE_UNITS = DEFAULT_MAX_UNITS_PER_CLASS * 16;

/** 单份 AAT 全部证据的单元总量上限（防「多条大快照/增量」放大 CPU/内存）。 */
const MAX_TOTAL_EVIDENCE_UNITS = 1_000_000;

/** 单份 AAT 的校准单元事件条数上限（防海量空增量拖慢复核）。 */
const MAX_UNITS_RECORDS = 16_384;

/**
 * 复核期**保留态**单元总量上限（跨快照累计）。
 *
 * 为什么不能只算「追加单元」（2026-11-11 审计 P2）：每条 `delta` 事件都会物化一份
 * `base + appended` 的新数组并留在 `unitsBySnapshot` 里（决策要按快照 id 回查全类单元）。
 * 于是一份 full(49k 单元) + 16k 条各 +1 的 delta，虽然「追加总量」和「单类长度」都在
 * 上限内，保留态却是 Σ(49k+i) ≈ 9.4e8 个指针（≈7.5 GB）——5 MB 的恶意包就能把复核器
 * OOM，而复核器处理的恰恰是不可信的交付物。
 *
 * 上限取「证据总量 × 8」：单份证据的保留态允许比它的纯单元数多（同一批单元会随快照
 * 演进被物化多次），但必须是**线性**倍数而不是快照数的平方。
 */
const MAX_RETAINED_EVIDENCE_UNITS = MAX_TOTAL_EVIDENCE_UNITS * 8;

/** 复核期累计预算（跨快照共享）。 */
interface VerifyBudget {
  /** 已读入的单元数（full + 各 delta 的追加量）。 */
  units: number;
  /** 已读入的单元事件条数。 */
  unitsRecords: number;
  /** 已保留（物化）的全类单元槽位总数——防增量链的平方级放大。 */
  retained: number;
}

/** 效果类枚举（与校准器共享同一份类序）。 */
const EFFECT_CLASS = Shape.literal(...CALIBRATION_CLASSES);

/** 单元形状（语义范围在复核器里另查）。 */
const UNIT_SHAPE = Shape.objectOf({
  score: Shape.isNumber,
  adverse: Shape.literal(0, 1),
});

/** 三类单元表形状。 */
const UNITS_BY_CLASS_SHAPE = Shape.objectOf({
  READ_ONLY: Shape.arrayOf(UNIT_SHAPE),
  STATE_MUTATING: Shape.arrayOf(UNIT_SHAPE),
  PRIVILEGED_ACTUATE: Shape.arrayOf(UNIT_SHAPE),
});

/** 增量单元表形状（允许只含部分类）。 */
const APPENDED_BY_CLASS_SHAPE = Shape.objectOf({
  READ_ONLY: Shape.optional(Shape.arrayOf(UNIT_SHAPE)),
  STATE_MUTATING: Shape.optional(Shape.arrayOf(UNIT_SHAPE)),
  PRIVILEGED_ACTUATE: Shape.optional(Shape.arrayOf(UNIT_SHAPE)),
});

/** sidecar 事件形状（full/delta 二选一）。 */
const UNITS_EVENT_SHAPE = Shape.objectOf({
  event: Shape.literal('calibration_units'),
  snapshot_id: Shape.isString,
  base_snapshot_id: Shape.nullable(Shape.isString),
  mode: Shape.literal('full', 'delta'),
  units_by_class: Shape.optional(UNITS_BY_CLASS_SHAPE),
  appended_by_class: Shape.optional(APPENDED_BY_CLASS_SHAPE),
});

/** 快照元数据形状。 */
const SNAPSHOT_SHAPE = Shape.objectOf({
  event: Shape.literal('calibration_snapshot'),
  snapshot_id: Shape.isString,
  effect_class: EFFECT_CLASS,
  alpha: Shape.isNumber,
  min_calibration: Shape.isNonNegativeInt,
  digest: Shape.isString,
  global_digest: Shape.isString,
  threshold: Shape.isNumber,
  unit_count: Shape.isNonNegativeInt,
});

/** 风险特征形状（AAT 内的风险分输入）。 */
const RISK_FEATURES_SHAPE = Shape.objectOf({
  tool_name: Shape.isString,
  arg_keys: Shape.isNonNegativeInt,
  intent_kind: Shape.literal(...TOOL_INTENT_KINDS),
  intent_risk: Shape.literal(...TOOL_INTENT_RISKS),
  mutating: Shape.isBoolean,
});

/** 决策共形块形状。 */
const CONFORMAL_SHAPE = Shape.objectOf({
  alpha: Shape.isNumber,
  threshold: Shape.isNumber,
  risk_score: Shape.isNumber,
  effect_class: EFFECT_CLASS,
  calibration_digest: Shape.isString,
  class_digest: Shape.isString,
  calibration_snapshot_id: Shape.isString,
  unit_count: Shape.isNonNegativeInt,
  risk_features: RISK_FEATURES_SHAPE,
  risk_model_digest: Shape.isString,
});

/** 解析后的快照元数据。 */
interface SnapshotMeta {
  readonly recordId: string;
  readonly snapshotId: string;
  readonly effectClass: ToolEffectClass;
  readonly alpha: number;
  readonly minCalibration: number;
  readonly digest: string;
  readonly globalDigest: string;
  readonly threshold: number;
  readonly unitCount: number;
}

/** 已通过摘要/阈值校验的快照（缓存，避免同一快照多次重算）。 */
interface VerifiedSnapshot {
  readonly meta: SnapshotMeta;
  readonly unitsByClass: CalibrationUnitsByClass;
}

/** AAT 共形证据复核器（纯静态、无状态）。 */
export class ConformalAatVerifier {
  private constructor() {}

  /**
   * 复核全部共形单元/快照/决策。
   * @param records AAT 记录（按链序；单元/快照必须出现在引用它的决策之前）。
   * @returns 复核结论（问题码 + 统计）。
   */
  public static verify(records: readonly AatRecord[]): ConformalAatVerdict {
    const problems: ConformalAatProblem[] = [];
    const budget: VerifyBudget = { units: 0, unitsRecords: 0, retained: 0 };
    const unitsBySnapshot = new Map<string, CalibrationUnitsByClass>();
    const snapshots = new Map<string, SnapshotMeta>();
    const verifiedSnapshots = new Map<string, VerifiedSnapshot>();
    let checkedDecisions = 0;
    for (const record of records) {
      // AAT 是外部输入：缺 actionDetail / 记录为 null 时必须报码，不得 TypeError。
      if (!Shape.isObject(record) || !Shape.isObject(record.actionDetail)) {
        problems.push({
          code: 'CONFORMAL_FIELD_INVALID',
          detail: 'audit record or actionDetail is not an object',
        });
        continue;
      }
      const detail = record.actionDetail;
      if (detail['event'] === 'calibration_units') {
        ConformalAatVerifier.verifyUnitsRecord(
          record,
          detail,
          budget,
          unitsBySnapshot,
          problems,
        );
        continue;
      }
      if (detail['event'] === 'calibration_snapshot') {
        ConformalAatVerifier.verifySnapshotRecord(record, detail, snapshots, problems);
        continue;
      }
      if (record.actionType !== 'decision') continue;
      if (detail['conformal'] === undefined) {
        if (detail['evaluator_id'] === 'tool-gate+conformal') {
          problems.push({
            code: 'CONFORMAL_FIELD_INVALID',
            recordId: record.recordId,
            detail: 'evaluator_id says conformal but the conformal block is missing',
          });
        }
        continue;
      }
      checkedDecisions += 1;
      ConformalAatVerifier.verifyDecision(
        record,
        detail,
        snapshots,
        unitsBySnapshot,
        verifiedSnapshots,
        problems,
      );
    }
    return {
      ok: problems.length === 0,
      problems,
      checkedDecisions,
      snapshots: snapshots.size,
    };
  }

  /**
   * 校验并解析一条 `calibration_units` 事件，按 base 还原全类单元。
   * @param record AAT 记录（问题定位）。
   * @param detail actionDetail。
   * @param budget 单元预算（写）。
   * @param unitsBySnapshot 快照 id → 全类单元（写）。
   * @param problems 问题收集器（写）。
   * @returns 无返回值。
   */
  private static verifyUnitsRecord(
    record: AatRecord,
    detail: Readonly<Record<string, unknown>>,
    budget: VerifyBudget,
    unitsBySnapshot: Map<string, CalibrationUnitsByClass>,
    problems: ConformalAatProblem[],
  ): void {
    budget.unitsRecords += 1;
    if (budget.unitsRecords > MAX_UNITS_RECORDS) {
      problems.push({
        code: 'CONFORMAL_UNITS_INVALID',
        recordId: record.recordId,
        detail: `units records exceed bound ${String(MAX_UNITS_RECORDS)}`,
      });
      return;
    }
    if (!UNITS_EVENT_SHAPE(detail)) {
      problems.push({
        code: 'CONFORMAL_FIELD_INVALID',
        recordId: record.recordId,
        detail: 'calibration_units shape is invalid',
      });
      return;
    }
    const payload = detail;
    if (payload.mode === 'full') {
      const units = payload.units_by_class;
      if (units === undefined) {
        problems.push({
          code: 'CONFORMAL_UNITS_MISSING',
          recordId: record.recordId,
          detail: 'full calibration_units record has no units_by_class',
        });
        return;
      }
      const invalid = ConformalAatVerifier.invalidUnits(units);
      if (invalid !== undefined) {
        problems.push({ code: 'CONFORMAL_UNITS_INVALID', recordId: record.recordId, detail: invalid });
        return;
      }
      const counted = ConformalAatVerifier.countUnits(units);
      budget.units += counted;
      if (budget.units > MAX_TOTAL_EVIDENCE_UNITS) {
        problems.push({
          code: 'CONFORMAL_UNITS_INVALID',
          recordId: record.recordId,
          detail: `total units ${String(budget.units)} exceeds evidence budget`,
        });
        return;
      }
      const reserved = ConformalAatVerifier.reserveRetained(budget, counted, record.recordId);
      if (reserved !== undefined) {
        problems.push(reserved);
        return;
      }
      unitsBySnapshot.set(payload.snapshot_id, units);
      return;
    }
    const appended = payload.appended_by_class;
    if (appended === undefined || payload.base_snapshot_id === null) {
      problems.push({
        code: 'CONFORMAL_UNITS_MISSING',
        recordId: record.recordId,
        detail: 'delta calibration_units record lacks base/appended units',
      });
      return;
    }
    const base = unitsBySnapshot.get(payload.base_snapshot_id);
    if (base === undefined) {
      problems.push({
        code: 'CONFORMAL_UNITS_MISSING',
        recordId: record.recordId,
        detail: `base snapshot ${payload.base_snapshot_id} has no units`,
      });
      return;
    }
    const merged = ConformalAatVerifier.applyDelta(base, appended);
    const invalid = ConformalAatVerifier.invalidUnits(merged);
    if (invalid !== undefined) {
      problems.push({ code: 'CONFORMAL_UNITS_INVALID', recordId: record.recordId, detail: invalid });
      return;
    }
    const added = ConformalAatVerifier.countUnits(appended);
    budget.units += added;
    if (budget.units > MAX_TOTAL_EVIDENCE_UNITS) {
      problems.push({
        code: 'CONFORMAL_UNITS_INVALID',
        recordId: record.recordId,
        detail: `total units ${String(budget.units)} exceeds evidence budget`,
      });
      return;
    }
    // 增量也要为**物化后的整份**单元占预算：否则「多份增量各自复制基线」会把保留态
    // 放大成 O(快照数 × 基线大小)（见 MAX_RETAINED_EVIDENCE_UNITS 的推导）。
    const reserved = ConformalAatVerifier.reserveRetained(
      budget,
      ConformalAatVerifier.countUnits(merged),
      record.recordId,
    );
    if (reserved !== undefined) {
      problems.push(reserved);
      return;
    }
    unitsBySnapshot.set(payload.snapshot_id, merged);
  }

  /**
   * 校验并存储一条快照元数据。
   * @param record AAT 记录。
   * @param detail actionDetail。
   * @param snapshots 快照表（写）。
   * @param problems 问题收集器（写）。
   * @returns 无返回值。
   */
  private static verifySnapshotRecord(
    record: AatRecord,
    detail: Readonly<Record<string, unknown>>,
    snapshots: Map<string, SnapshotMeta>,
    problems: ConformalAatProblem[],
  ): void {
    if (!SNAPSHOT_SHAPE(detail)) {
      problems.push({
        code: 'CONFORMAL_FIELD_INVALID',
        recordId: record.recordId,
        detail: 'calibration_snapshot shape is invalid',
      });
      return;
    }
    const parsed = detail;
    const range = ConformalAatVerifier.checkRanges(
      parsed.alpha,
      parsed.threshold,
      parsed.min_calibration,
      parsed.unit_count,
    );
    if (range !== undefined) {
      problems.push({ code: 'CONFORMAL_FIELD_INVALID', recordId: record.recordId, detail: range });
      return;
    }
    snapshots.set(parsed.snapshot_id, {
      recordId: record.recordId,
      snapshotId: parsed.snapshot_id,
      effectClass: parsed.effect_class,
      alpha: parsed.alpha,
      minCalibration: parsed.min_calibration,
      digest: parsed.digest,
      globalDigest: parsed.global_digest,
      threshold: parsed.threshold,
      unitCount: parsed.unit_count,
    });
  }

  /**
   * 校验一条共形决策。
   * @param record AAT 记录。
   * @param detail actionDetail。
   * @param snapshots 快照元数据表。
   * @param unitsBySnapshot 快照单元表。
   * @param verifiedSnapshots 已校验快照缓存（写）。
   * @param problems 问题收集器（写）。
   * @returns 无返回值。
   */
  private static verifyDecision(
    record: AatRecord,
    detail: Readonly<Record<string, unknown>>,
    snapshots: Map<string, SnapshotMeta>,
    unitsBySnapshot: Map<string, CalibrationUnitsByClass>,
    verifiedSnapshots: Map<string, VerifiedSnapshot>,
    problems: ConformalAatProblem[],
  ): void {
    if (detail['evaluator_id'] !== 'tool-gate+conformal') {
      problems.push({
        code: 'CONFORMAL_FIELD_INVALID',
        recordId: record.recordId,
        detail: `evaluator_id must be tool-gate+conformal, got ${String(detail['evaluator_id'])}`,
      });
    }
    const block = detail['conformal'];
    if (!CONFORMAL_SHAPE(block)) {
      problems.push({
        code: 'CONFORMAL_FIELD_INVALID',
        recordId: record.recordId,
        detail: 'decision conformal block shape is invalid',
      });
      return;
    }
    const parsed = block;
    const range = ConformalAatVerifier.checkRanges(
      parsed.alpha,
      parsed.threshold,
      1,
      parsed.unit_count,
    );
    if (range !== undefined) {
      problems.push({ code: 'CONFORMAL_FIELD_INVALID', recordId: record.recordId, detail: range });
      return;
    }
    if (parsed.risk_score < 0 || parsed.risk_score > 1) {
      problems.push({
        code: 'CONFORMAL_FIELD_INVALID',
        recordId: record.recordId,
        detail: `risk_score out of [0,1]: ${String(parsed.risk_score)}`,
      });
      return;
    }
    const riskProblem = ConformalAatVerifier.checkRisk(record, detail, parsed);
    if (riskProblem !== undefined) {
      problems.push(riskProblem);
      return;
    }
    const meta = snapshots.get(parsed.calibration_snapshot_id);
    if (meta === undefined) {
      problems.push({
        code: 'CONFORMAL_SNAPSHOT_MISSING',
        recordId: record.recordId,
        detail: `snapshot ${parsed.calibration_snapshot_id} not found before decision`,
      });
      return;
    }
    const verified = ConformalAatVerifier.resolveSnapshot(
      meta,
      unitsBySnapshot,
      verifiedSnapshots,
      problems,
    );
    if (verified === undefined) return;
    if (
      verified.meta.effectClass !== parsed.effect_class ||
      verified.meta.alpha !== parsed.alpha ||
      verified.meta.unitCount !== parsed.unit_count ||
      verified.meta.digest !== parsed.class_digest ||
      verified.meta.globalDigest !== parsed.calibration_digest
    ) {
      problems.push({
        code: 'CONFORMAL_SNAPSHOT_MISMATCH',
        recordId: record.recordId,
        detail: 'decision fields do not match its calibration snapshot',
      });
      return;
    }
    if (verified.meta.threshold !== parsed.threshold) {
      problems.push({
        code: 'CONFORMAL_THRESHOLD_MISMATCH',
        recordId: record.recordId,
        detail: `decision threshold ${String(parsed.threshold)} != snapshot ${String(verified.meta.threshold)}`,
      });
      return;
    }
    if (!(parsed.risk_score < parsed.threshold)) {
      problems.push({
        code: 'CONFORMAL_RISK_ABOVE_THRESHOLD',
        recordId: record.recordId,
        detail: `risk_score ${String(parsed.risk_score)} >= threshold ${String(parsed.threshold)}`,
      });
    }
  }

  /**
   * 用记录内风险特征 + 同一权重模型重算 riskScore。
   * @param record AAT 记录。
   * @param detail actionDetail（取 tool_name）。
   * @param conformal 已解析的共形块。
   * @returns 问题；一致时 undefined。
   */
  private static checkRisk(
    record: AatRecord,
    detail: Readonly<Record<string, unknown>>,
    conformal: {
      readonly risk_score: number;
      readonly risk_features: {
        readonly tool_name: string;
        readonly arg_keys: number;
        readonly intent_kind: (typeof TOOL_INTENT_KINDS)[number];
        readonly intent_risk: (typeof TOOL_INTENT_RISKS)[number];
        readonly mutating: boolean;
      };
      readonly risk_model_digest: string;
    },
  ): ConformalAatProblem | undefined {
    const features = conformal.risk_features;
    if (features.tool_name !== detail['tool_name']) {
      return {
        code: 'CONFORMAL_RISK_SCORE_MISMATCH',
        recordId: record.recordId,
        detail: `risk tool_name ${features.tool_name} != decision ${String(detail['tool_name'])}`,
      };
    }
    const modelDigest = ToolRiskScorer.modelDigest();
    if (conformal.risk_model_digest !== modelDigest) {
      return {
        code: 'CONFORMAL_RISK_MODEL_MISMATCH',
        recordId: record.recordId,
        detail: `risk model digest ${conformal.risk_model_digest} != ${modelDigest}`,
      };
    }
    const riskFeatures: RiskFeatures = {
      toolName: features.tool_name,
      argKeys: features.arg_keys,
      intentKind: features.intent_kind,
      intentRisk: features.intent_risk,
      mutating: features.mutating,
    };
    const expected = ToolRiskScorer.scoreOf(riskFeatures);
    if (expected !== conformal.risk_score) {
      return {
        code: 'CONFORMAL_RISK_SCORE_MISMATCH',
        recordId: record.recordId,
        detail: `risk_score ${String(conformal.risk_score)} != recomputed ${String(expected)}`,
      };
    }
    return undefined;
  }

  /**
   * 解析并校验快照的单元/摘要/阈值（缓存）。
   * @param meta 快照元数据。
   * @param unitsBySnapshot 快照单元表。
   * @param verifiedSnapshots 已校验缓存（写）。
   * @param problems 问题收集器（写）。
   * @returns 已校验快照；缺失/不一致时 undefined（并写入问题）。
   */
  private static resolveSnapshot(
    meta: SnapshotMeta,
    unitsBySnapshot: Map<string, CalibrationUnitsByClass>,
    verifiedSnapshots: Map<string, VerifiedSnapshot>,
    problems: ConformalAatProblem[],
  ): VerifiedSnapshot | undefined {
    const cached = verifiedSnapshots.get(meta.snapshotId);
    if (cached !== undefined) return cached;
    const units = unitsBySnapshot.get(meta.snapshotId);
    if (units === undefined) {
      problems.push({
        code: 'CONFORMAL_UNITS_MISSING',
        recordId: meta.recordId,
        detail: `snapshot ${meta.snapshotId} has no calibration_units record`,
      });
      return undefined;
    }
    const classUnits = units[meta.effectClass];
    if (classUnits.length !== meta.unitCount) {
      problems.push({
        code: 'CONFORMAL_UNITS_INVALID',
        recordId: meta.recordId,
        detail: `unit_count ${String(meta.unitCount)} != units.length ${String(classUnits.length)}`,
      });
      return undefined;
    }
    const classDigest = ConformalEvidenceBuilder.unitsDigest(classUnits);
    if (classDigest !== meta.digest) {
      problems.push({
        code: 'CONFORMAL_DIGEST_MISMATCH',
        recordId: meta.recordId,
        detail: `class digest expected ${classDigest}`,
      });
      return undefined;
    }
    const allUnits: CalibrationUnit[] = [];
    for (const effectClass of CALIBRATION_CLASSES) {
      allUnits.push(...units[effectClass]);
    }
    const globalDigest = ConformalEvidenceBuilder.unitsDigest(allUnits);
    if (globalDigest !== meta.globalDigest) {
      problems.push({
        code: 'CONFORMAL_DIGEST_MISMATCH',
        recordId: meta.recordId,
        detail: `global digest expected ${globalDigest}`,
      });
      return undefined;
    }
    const expectedId = ConformalEvidenceBuilder.snapshotId({
      effectClass: meta.effectClass,
      alpha: meta.alpha,
      minCalibration: meta.minCalibration,
      units: classUnits,
      globalDigest: meta.globalDigest,
    });
    if (expectedId !== meta.snapshotId) {
      problems.push({
        code: 'CONFORMAL_SNAPSHOT_MISMATCH',
        recordId: meta.recordId,
        detail: `snapshot_id expected ${expectedId}`,
      });
      return undefined;
    }
    const recomputed = ConformalRiskCalibrator.threshold(
      classUnits,
      meta.alpha,
      meta.minCalibration,
    );
    if (!recomputed.calibrated || recomputed.threshold !== meta.threshold) {
      problems.push({
        code: 'CONFORMAL_THRESHOLD_MISMATCH',
        recordId: meta.recordId,
        detail: `snapshot threshold ${String(meta.threshold)} != recomputed ${String(recomputed.threshold)}`,
      });
      return undefined;
    }
    const verified: VerifiedSnapshot = { meta, unitsByClass: units };
    verifiedSnapshots.set(meta.snapshotId, verified);
    return verified;
  }

  /**
   * 为将要保留的全类单元占预算（防止增量链平方级放大保留态）。
   * @param budget 预算（写）。
   * @param units 本次要保留的单元槽位数（物化后整份长度）。
   * @param recordId 记录 id（问题定位）。
   * @returns 超限时的问题；未超限为 undefined。
   */
  private static reserveRetained(
    budget: VerifyBudget,
    units: number,
    recordId: string,
  ): ConformalAatProblem | undefined {
    budget.retained += units;
    if (budget.retained <= MAX_RETAINED_EVIDENCE_UNITS) return undefined;
    return {
      code: 'CONFORMAL_UNITS_INVALID',
      recordId,
      detail: `retained units ${String(budget.retained)} exceed bound ${String(MAX_RETAINED_EVIDENCE_UNITS)}`,
    };
  }

  /**
   * 把增量单元合并到基线（复制数组，避免污染缓存）。
   * @param base 基线全类单元。
   * @param appended 按类追加。
   * @returns 合并后的全类单元。
   */
  private static applyDelta(
    base: CalibrationUnitsByClass,
    appended: Readonly<Record<ToolEffectClass, readonly CalibrationUnit[] | undefined>>,
  ): CalibrationUnitsByClass {
    const out = {} as Record<ToolEffectClass, readonly CalibrationUnit[]>;
    for (const effectClass of CALIBRATION_CLASSES) {
      const extra = appended[effectClass] ?? [];
      out[effectClass] = extra.length === 0 ? base[effectClass] : [...base[effectClass], ...extra];
    }
    return out;
  }

  /**
   * 校验全类单元的结构/范围/上限。
   * @param units 全类单元。
   * @returns 问题描述；合法时 undefined。
   */
  private static invalidUnits(units: CalibrationUnitsByClass): string | undefined {
    for (const effectClass of CALIBRATION_CLASSES) {
      const list = units[effectClass];
      if (list.length > MAX_EVIDENCE_UNITS) {
        return `${effectClass} units ${String(list.length)} exceed bound ${String(MAX_EVIDENCE_UNITS)}`;
      }
      for (const unit of list) {
        if (!(unit.score >= 0 && unit.score <= 1)) {
          return `${effectClass} unit score out of [0,1]: ${String(unit.score)}`;
        }
      }
    }
    return undefined;
  }

  /**
   * 统计全类单元总量。
   * @param units 全类/部分类单元。
   * @returns 单元数。
   */
  private static countUnits(
    units: Readonly<Record<ToolEffectClass, readonly CalibrationUnit[] | undefined>>,
  ): number {
    let total = 0;
    for (const effectClass of CALIBRATION_CLASSES) {
      total += units[effectClass]?.length ?? 0;
    }
    return total;
  }

  /**
   * 数值范围检查（形状之后的语义层）。
   * @param alpha 风险预算。
   * @param threshold 阈值。
   * @param minCalibration 最少校准量。
   * @param unitCount 单元数。
   * @returns 问题描述；全部合法时为 undefined。
   */
  private static checkRanges(
    alpha: number,
    threshold: number,
    minCalibration: number,
    unitCount: number,
  ): string | undefined {
    if (!(alpha > 0 && alpha < 1)) return `alpha out of (0,1): ${String(alpha)}`;
    if (!(threshold >= 0 && threshold <= 1)) return `threshold out of [0,1]: ${String(threshold)}`;
    if (minCalibration < 1) return `min_calibration must be >= 1: ${String(minCalibration)}`;
    if (unitCount < minCalibration) {
      return `unit_count ${String(unitCount)} < min_calibration ${String(minCalibration)}`;
    }
    return undefined;
  }
}
