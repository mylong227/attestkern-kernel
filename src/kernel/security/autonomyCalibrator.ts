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

import { createHash } from 'node:crypto';
import { Jcs } from '../receipts/jcs.ts';
import {
  ConformalRiskCalibrator,
  type CalibrationResult,
  type CalibrationUnit,
} from './conformalRiskCalibrator.ts';

/** 校准的效果类（与 CTA 效果类同源；READ_ONLY 也进校准——只读工具同样可能被策略要求审批）。 */
export type CalibrationEffectClass = 'READ_ONLY' | 'STATE_MUTATING' | 'PRIVILEGED_ACTUATE';

/** 全部效果类（确定性序）。 */
export const CALIBRATION_CLASSES: readonly CalibrationEffectClass[] = [
  'READ_ONLY',
  'STATE_MUTATING',
  'PRIVILEGED_ACTUATE',
];

/** 每效果类配置。 */
export interface ClassBudget {
  /** 风险预算 α（0,1 开区间）。 */
  readonly alpha: number;
}

/** 校准快照（离线可复核：digest 决定阈值，digest 由单元决定）。 */
export interface CalibrationSnapshot {
  /** 各类单元数。 */
  readonly counts: Readonly<Record<CalibrationEffectClass, number>>;
  /** 校准集摘要（SHA-256(JCS(units))；空集为全零）——阈值可由它离线重算。 */
  readonly digest: string;
}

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
    maxUnitsPerClass = 4096,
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
    this.digests.set(effectClass, this.digestOf(list));
    this.cached.delete(effectClass);
  }

  /**
   * 取某效果类的当前阈值（带保证才 `calibrated:true`；记忆化按摘要）。
   * @param effectClass 效果类。
   * @returns 阈值结论（不可校准时显式原因）。
   */
  public thresholdFor(effectClass: CalibrationEffectClass): CalibrationResult {
    const list = this.units.get(effectClass) ?? [];
    const digest = list.length === 0 ? '0'.repeat(64) : (this.digests.get(effectClass) ?? this.digestOf(list));
    const hit = this.cached.get(effectClass);
    if (hit !== undefined && hit.digest === digest) {
      return hit.result;
    }
    const result = ConformalRiskCalibrator.threshold(list, this.budgets[effectClass]!.alpha, this.minCalibration);
    this.cached.set(effectClass, { digest, result });
    return result;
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
    return { counts, digest: all.length === 0 ? '0'.repeat(64) : this.digestOf(all) };
  }

  /**
   * 校准集摘要：`SHA-256(JCS(units))`（顺序敏感——单元按吸收序，重放可得同序）。
   * @param units 单元列表。
   * @returns 64 位十六进制摘要。
   */
  private digestOf(units: readonly CalibrationUnit[]): string {
    return createHash('sha256').update(Jcs.serialize(units), 'utf8').digest('hex');
  }
}
