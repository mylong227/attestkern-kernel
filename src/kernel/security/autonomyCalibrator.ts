/**
 * 校准自主性运行时（M45）：吸收校准单元 + 按效果类维护共形阈值。
 *
 * ## 数据从哪来（全部是内核已有事实，无新传感器）
 *
 * - `tool_result(ok=false)` 且**非策略拒绝**（execution-error 类）⇒ `adverse=1`；
 * - `tool_result(ok=true)` ⇒ `adverse=0`；
 * - 审批 deny（用户/策略拒绝）⇒ `adverse=1`；
 * - parse-error / 委托拒绝 / 取消等**结构性路径**不入集（它们不是「这次放权是否明智」的样本）。
 *
 * ## 有界与确定性
 *
 * 每效果类单元数上限 `maxUnitsPerClass`（FIFO 淘汰最旧，与全仓有界缓存纪律一致）；
 * 阈值按「校准集摘要」记忆化——吸收新单元后摘要变化，下一次查询重算（摊还 O(1)）。
 *
 * ## 诚实边界
 *
 * 「用户 deny 一定是正确判卷」不被证明——校准学的是历史审批/执行结果；
 * 分布漂移（工具面变更、用户偏好变化）会削弱可交换性前提（显式不做漂移检测，记账）。
 */

import type { CalibrationEffectClass } from "../../contracts/ports/security/calibrationEffectClass.ts";
import type { ClassBudget } from "./autonomyCalibrator/classBudget.ts";
import { ConformalEvidenceBuilder } from './conformalEvidenceBuilder.ts';
import {
ConformalRiskCalibrator,
type CalibrationResult,
type CalibrationUnit,
} from './conformalRiskCalibrator.ts';
export type { CalibrationEffectClass } from "../../contracts/ports/security/calibrationEffectClass.ts";
export type { CalibrationSnapshot } from "../../contracts/ports/security/calibrationSnapshot.ts";
export type { ClassBudget } from "./autonomyCalibrator/classBudget.ts";

/** 全部效果类（确定性序）。 */
export const CALIBRATION_CLASSES: readonly CalibrationEffectClass[] = [
  'READ_ONLY',
  'STATE_MUTATING',
  'PRIVILEGED_ACTUATE',
];

/** 每类校准单元出厂上限（M47 复核器以此为基准留外部输入余量）。 */
export const DEFAULT_MAX_UNITS_PER_CLASS = 4096;

import type { CalibrationSnapshot } from "../../contracts/ports/security/calibrationSnapshot.ts";

export class AutonomyCalibrator {
  /** 每类单元上限（FIFO）。 */
  private readonly maxUnitsPerClass: number;
  /** 最少校准单元数。 */
  private readonly minCalibration: number;
  /** 各类风险预算。 */
  private readonly budgets: Readonly<Record<CalibrationEffectClass, ClassBudget>>;
  /** 各类校准单元（FIFO）。 */
  private readonly units = new Map<CalibrationEffectClass, CalibrationUnit[]>();
  /** 阈值记忆化：类 → 计算时的 digest → 结论。 */
  private readonly cached = new Map<CalibrationEffectClass, { digest: string; result: CalibrationResult }>();
  /** 各类当前摘要（吸收即失效）。 */
  private readonly digests = new Map<CalibrationEffectClass, string>();

  /**
   * @param budgets 各类 α 预算。
   * @param minCalibration 最少校准单元数。
   * @param maxUnitsPerClass 每类单元上限（FIFO 淘汰）。
   */
  public constructor(
    budgets: Readonly<Record<CalibrationEffectClass, ClassBudget>>,
    minCalibration: number,
    maxUnitsPerClass = DEFAULT_MAX_UNITS_PER_CLASS,
  ) {
    this.budgets = budgets;
    this.minCalibration = minCalibration;
    this.maxUnitsPerClass = maxUnitsPerClass;
  }

  /**
   * 吸收一个校准单元。
   * @param effectClass 效果类。
   * @param score 该调用在审批前的确定性风险分。
   * @param adverse 二元结果（1 = 不利）。
   * @returns 无返回值。
   */
  public observe(effectClass: CalibrationEffectClass, score: number, adverse: 0 | 1): void {
    if (!CALIBRATION_CLASSES.includes(effectClass)) return;
    if (!Number.isFinite(score)) return;
    if (adverse !== 0 && adverse !== 1) return;
    const list = this.units.get(effectClass) ?? [];
    list.push({ score: Math.min(1, Math.max(0, score)), adverse });
    while (list.length > this.maxUnitsPerClass) {
      list.shift();
    }
    this.units.set(effectClass, list);
    // 摘要与单元同步写入：此处必须直接重算，不能借 `classDigestOf`（它会优先读旧缓存）。
    this.digests.set(effectClass, ConformalEvidenceBuilder.unitsDigest(list));
    this.cached.delete(effectClass);
  }

  /**
   * 取某效果类的当前阈值（带保证才 `calibrated:true`；记忆化按摘要）。
   * @param effectClass 效果类。
   * @returns 阈值结论（不可校准时显式原因）。
   */
  public thresholdFor(effectClass: CalibrationEffectClass): CalibrationResult {
    const list = this.units.get(effectClass) ?? [];
    const digest = this.classDigestOf(effectClass);
    const hit = this.cached.get(effectClass);
    if (hit !== undefined && hit.digest === digest) {
      return hit.result;
    }
    const result = ConformalRiskCalibrator.threshold(list, this.budgets[effectClass]!.alpha, this.minCalibration);
    this.cached.set(effectClass, { digest, result });
    return result;
  }

  /**
   * 取某效果类的校准单元副本（M47 快照：放行瞬间的完整单元集）。
   * @param effectClass 效果类。
   * @returns 单元副本（顺序 = 吸收序；空类为空数组）。
   */
  public unitsOf(effectClass: CalibrationEffectClass): readonly CalibrationUnit[] {
    return [...(this.units.get(effectClass) ?? [])];
  }

  /**
   * 取三类校准单元副本（M47：全类摘要与类摘要都由它重算）。
   * @returns 按 `CALIBRATION_CLASSES` 固定序的三类单元。
   */
  public unitsSnapshot(): Readonly<Record<CalibrationEffectClass, readonly CalibrationUnit[]>> {
    const out = {} as Record<CalibrationEffectClass, readonly CalibrationUnit[]>;
    for (const effectClass of CALIBRATION_CLASSES) {
      out[effectClass] = [...(this.units.get(effectClass) ?? [])];
    }
    return out;
  }

  /**
   * 取某效果类的校准单元摘要（M47 单类重算口径）。
   * @param effectClass 效果类。
   * @returns `SHA-256(JCS(units))`；空类为 64 个 `0`。
   */
  public classDigestOf(effectClass: CalibrationEffectClass): string {
    const list = this.units.get(effectClass) ?? [];
    if (list.length === 0) return ConformalEvidenceBuilder.unitsDigest(list);
    // 结构不可达：`observe` 在写入单元的同一步写入摘要（只有 JSON 反序列化的裸实例
    // 才可能缺摘要）；这里的重算回退只为类型收窄。
    /* v8 ignore next */
    return this.digests.get(effectClass) ?? ConformalEvidenceBuilder.unitsDigest(list);
  }

  /**
   * 最少校准单元数（M47 快照记录携带，供离线复核下界）。
   * @returns 构造时注入的最小校准量。
   */
  public minCalibrationOf(): number {
    return this.minCalibration;
  }

  /**
   * 某效果类的风险预算 α（M47 证据只从校准器取，避免与 `alphaOf` 选项双源）。
   * @param effectClass 效果类。
   * @returns 该类 α（构造时注入）。
   */
  public alphaOf(effectClass: CalibrationEffectClass): number {
    return this.budgets[effectClass]!.alpha;
  }

  /**
   * 校准快照（观测 + 离线复核入口）。
   * @returns 各类计数与整体摘要。
   */
  public snapshot(): CalibrationSnapshot {
    const counts = {} as Record<CalibrationEffectClass, number>;
    const all: CalibrationUnit[] = [];
    for (const cls of CALIBRATION_CLASSES) {
      const list = this.units.get(cls) ?? [];
      counts[cls] = list.length;
      all.push(...list);
    }
    return { counts, digest: ConformalEvidenceBuilder.unitsDigest(all) };
  }
}
