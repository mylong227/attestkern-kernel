/**
 * AAT 共形证据离线复核（M47）。
 *
 * ## 它能回答什么
 *
 * 给定 `exportAat` 产出的记录数组（含 `calibration_snapshot` 生命周期记录），
 * 不运行内核即可回答：
 *
 *  1. 这条 `decision` 的共形放行引用了哪一组校准单元？
 *  2. 用这组单元按同一 CRC 公式重算，阈值是否与决策记录一致？
 *  3. 决策的风险分是否严格低于阈值（即「本该放行」）？
 *  4. 决策的 α / 效果类 / 单元数 / 摘要是否与快照逐字段一致？
 *
 * ## 与 `AatExporter.verify` 的分工
 *
 * `AatExporter.verify` 校验链、字段、时序（结构面）；本类只校验共形语义。
 * 两者都通过才是完整复核；本类**不做**链校验（避免第二份链实现）。
 *
 * ## fail-closed
 *
 * 形状不合法、快照缺失、单元缺失、摘要不符、阈值不符、风险分越界都报机读问题码；
 * 任何一条问题都使 `ok=false`，绝不静默通过。
 */
import type { AatRecord } from '../../contracts/ports/receipts/aat.ts';
import type {
  ConformalAatProblem,
  ConformalAatVerdict,
} from '../../contracts/ports/receipts/conformalAat.ts';
import type { CalibrationUnit } from '../../contracts/ports/security/calibrationUnit.ts';
import type { ToolEffectClass } from '../../contracts/ports/security/contextTaint.ts';
import { ConformalRiskCalibrator } from '../security/conformalRiskCalibrator.ts';
import { ConformalEvidenceBuilder } from '../security/conformalEvidenceBuilder.ts';
import {
  CALIBRATION_CLASSES,
  DEFAULT_MAX_UNITS_PER_CLASS,
} from '../security/autonomyCalibrator.ts';
import { Shape } from '../util/shapeGuard.ts';

/** 效果类枚举（与校准器共享同一份类序，避免第二份三元组手写）。 */
const EFFECT_CLASS = Shape.literal(...CALIBRATION_CLASSES);

/** 单元形状（语义范围在复核器里另查）。 */
const UNIT_SHAPE = Shape.objectOf({
  score: Shape.isNumber,
  adverse: Shape.literal(0, 1),
});

/** 快照 AAT 记录的形状（`units` 可缺席：摘要模式）。 */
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
  units: Shape.optional(Shape.arrayOf(UNIT_SHAPE)),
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
});

/**
 * 单快照单元硬上限（外部输入保护）。
 *
 * 内核出厂 `AutonomyCalibrator.maxUnitsPerClass = 4096`；这里留 16 倍余量，
 * 让自定义装配（更大窗口）仍可复核，同时挡住恶意 10⁷ 级数组。
 * 阈值重算已改为 O(n log n)，65k 单元仍在可控范围。
 */
const MAX_EVIDENCE_UNITS = DEFAULT_MAX_UNITS_PER_CLASS * 16;

/** 单份 AAT 全部快照的单元总量上限（防「多条大快照」放大 CPU/内存）。 */
const MAX_TOTAL_EVIDENCE_UNITS = 1_000_000;

/** 复核期累计预算（跨快照共享）。 */
interface VerifyBudget {
  units: number;
}

/** 复核期快照视图（已解析、已重算）。 */
interface VerifiedSnapshot {
  readonly recordId: string;
  readonly effectClass: ToolEffectClass;
  readonly alpha: number;
  readonly minCalibration: number;
  readonly units: readonly CalibrationUnit[] | undefined;
  readonly digest: string;
  readonly globalDigest: string;
  readonly threshold: number;
  readonly unitCount: number;
}

/** AAT 共形证据复核器（纯静态、无状态）。 */
export class ConformalAatVerifier {
  private constructor() {}

  /**
   * 复核全部共形决策与快照。
   * @param records AAT 记录（按链序；快照必须出现在引用它的决策之前）。
   * @returns 复核结论（问题码 + 统计）。
   */
  public static verify(records: readonly AatRecord[]): ConformalAatVerdict {
    const problems: ConformalAatProblem[] = [];
    const snapshots = new Map<string, VerifiedSnapshot>();
    const budget: VerifyBudget = { units: 0 };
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
      if (detail['event'] === 'calibration_snapshot') {
        ConformalAatVerifier.verifySnapshot(record, detail, snapshots, budget, problems);
        continue;
      }
      if (record.actionType !== 'decision') {
        continue;
      }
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
      ConformalAatVerifier.verifyDecision(record, detail, snapshots, problems);
    }
    return {
      ok: problems.length === 0,
      problems,
      checkedDecisions,
      snapshots: snapshots.size,
    };
  }

  /**
   * 校验一条快照并放入查找表。
   * @param record AAT 记录（问题定位/链序）。
   * @param detail actionDetail。
   * @param snapshots 快照表（写）。
   * @param budget 跨快照单元预算（写）。
   * @param problems 问题收集器（写）。
   * @returns 无返回值。
   */
  private static verifySnapshot(
    record: AatRecord,
    detail: Readonly<Record<string, unknown>>,
    snapshots: Map<string, VerifiedSnapshot>,
    budget: VerifyBudget,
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
    if (parsed.units === undefined) {
      problems.push({
        code: 'CONFORMAL_UNITS_MISSING',
        recordId: record.recordId,
        detail: 'snapshot carries no calibration units (includeCalibrationUnits=false?)',
      });
      snapshots.set(parsed.snapshot_id, {
        recordId: record.recordId,
        effectClass: parsed.effect_class,
        alpha: parsed.alpha,
        minCalibration: parsed.min_calibration,
        units: undefined,
        digest: parsed.digest,
        globalDigest: parsed.global_digest,
        threshold: parsed.threshold,
        unitCount: parsed.unit_count,
      });
      return;
    }
    if (parsed.units.length > MAX_EVIDENCE_UNITS) {
      problems.push({
        code: 'CONFORMAL_UNITS_INVALID',
        recordId: record.recordId,
        detail: `units ${String(parsed.units.length)} exceeds evidence bound ${String(MAX_EVIDENCE_UNITS)}`,
      });
      return;
    }
    budget.units += parsed.units.length;
    if (budget.units > MAX_TOTAL_EVIDENCE_UNITS) {
      problems.push({
        code: 'CONFORMAL_UNITS_INVALID',
        recordId: record.recordId,
        detail: `total units ${String(budget.units)} exceeds evidence budget ${String(MAX_TOTAL_EVIDENCE_UNITS)}`,
      });
      return;
    }
    if (parsed.units.length !== parsed.unit_count) {
      problems.push({
        code: 'CONFORMAL_UNITS_INVALID',
        recordId: record.recordId,
        detail: `unit_count ${String(parsed.unit_count)} != units.length ${String(parsed.units.length)}`,
      });
      return;
    }
    const invalidUnit = parsed.units.find(
      (unit) => unit.score < 0 || unit.score > 1,
    );
    if (invalidUnit !== undefined) {
      problems.push({
        code: 'CONFORMAL_UNITS_INVALID',
        recordId: record.recordId,
        detail: `unit score out of [0,1]: ${String(invalidUnit.score)}`,
      });
      return;
    }
    const expectedDigest = ConformalEvidenceBuilder.unitsDigest(parsed.units);
    if (expectedDigest !== parsed.digest) {
      problems.push({
        code: 'CONFORMAL_DIGEST_MISMATCH',
        recordId: record.recordId,
        detail: `digest expected ${expectedDigest}`,
      });
      return;
    }
    const expectedId = ConformalEvidenceBuilder.snapshotId({
      effectClass: parsed.effect_class,
      alpha: parsed.alpha,
      minCalibration: parsed.min_calibration,
      units: parsed.units,
      globalDigest: parsed.global_digest,
    });
    if (expectedId !== parsed.snapshot_id) {
      problems.push({
        code: 'CONFORMAL_SNAPSHOT_MISMATCH',
        recordId: record.recordId,
        detail: `snapshot_id expected ${expectedId}`,
      });
      return;
    }
    const recomputed = ConformalRiskCalibrator.threshold(
      parsed.units,
      parsed.alpha,
      parsed.min_calibration,
    );
    if (!recomputed.calibrated || recomputed.threshold !== parsed.threshold) {
      problems.push({
        code: 'CONFORMAL_THRESHOLD_MISMATCH',
        recordId: record.recordId,
        detail: `snapshot threshold ${String(parsed.threshold)} != recomputed ${String(recomputed.threshold)}`,
      });
      return;
    }
    snapshots.set(parsed.snapshot_id, {
      recordId: record.recordId,
      effectClass: parsed.effect_class,
      alpha: parsed.alpha,
      minCalibration: parsed.min_calibration,
      units: parsed.units,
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
   * @param snapshots 已解析快照表。
   * @param problems 问题收集器（写）。
   * @returns 无返回值。
   */
  private static verifyDecision(
    record: AatRecord,
    detail: Readonly<Record<string, unknown>>,
    snapshots: Map<string, VerifiedSnapshot>,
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
    const snapshot = snapshots.get(parsed.calibration_snapshot_id);
    if (snapshot === undefined) {
      problems.push({
        code: 'CONFORMAL_SNAPSHOT_MISSING',
        recordId: record.recordId,
        detail: `snapshot ${parsed.calibration_snapshot_id} not found before decision`,
      });
      return;
    }
    if (
      snapshot.effectClass !== parsed.effect_class ||
      snapshot.alpha !== parsed.alpha ||
      snapshot.unitCount !== parsed.unit_count ||
      snapshot.digest !== parsed.class_digest ||
      snapshot.globalDigest !== parsed.calibration_digest
    ) {
      problems.push({
        code: 'CONFORMAL_SNAPSHOT_MISMATCH',
        recordId: record.recordId,
        detail: 'decision fields do not match its calibration snapshot',
      });
      return;
    }
    if (snapshot.units === undefined) {
      // 快照层已报 CONFORMAL_UNITS_MISSING；决策层不再重复报同一根因。
      return;
    }
    if (snapshot.threshold !== parsed.threshold) {
      problems.push({
        code: 'CONFORMAL_THRESHOLD_MISMATCH',
        recordId: record.recordId,
        detail: `decision threshold ${String(parsed.threshold)} != snapshot ${String(snapshot.threshold)}`,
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
