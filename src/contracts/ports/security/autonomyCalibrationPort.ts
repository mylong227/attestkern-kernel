import type { CalibrationEffectClass } from './calibrationSnapshot.ts';
import type { CalibrationResult } from './calibrationResult.ts';
import type { CalibrationSnapshot } from './calibrationSnapshot.ts';
import type { CalibrationUnit } from './calibrationUnit.ts';

/**
 * 校准自主性运行时端口（阶段4-d-6-b，ADR-007 第 3 类）：吸收单元 + 按效果类维护共形阈值。
 *
 * `AutonomyCalibrator` 实现（kernel/security，摘要计算依赖 `node:crypto`）由组合根装配；
 * 放行装饰器（core）只认本端口。与 {@link CalibrationFeed} 的分工：`observe` 由装饰器按
 * 「调用 + 结果」上报（分数/效果类已算好）；`CalibrationFeed.observeCall` 的调用特征
 * 内算口径由装饰器承担（它持有评分/效果类端口），校准运行时本身不做特征计算。
 */
export interface AutonomyCalibrationPort {
  /**
   * 吸收一个校准单元（分数/效果类由调用方按统一口径算好）。
   * @param effectClass 效果类。
   * @param score 该调用在审批前的确定性风险分。
   * @param adverse 二元结果（1 = 不利）。
   */
  observe(effectClass: CalibrationEffectClass, score: number, adverse: 0 | 1): void;

  /**
   * 取某效果类的当前阈值（带保证才 `calibrated:true`）。
   * @param effectClass 效果类。
   * @returns 阈值结论（不可校准时显式原因）。
   */
  thresholdFor(effectClass: CalibrationEffectClass): CalibrationResult;

  /**
   * 取三类校准单元副本（快照：放行瞬间的完整单元集，按固定类序）。
   * @returns 三类单元副本。
   */
  unitsSnapshot(): Readonly<Record<CalibrationEffectClass, readonly CalibrationUnit[]>>;

  /**
   * 取某效果类的校准单元摘要（单类重算口径）。
   * @param effectClass 效果类。
   * @returns `SHA-256(JCS(units))`；空类为 64 个 `0`。
   */
  classDigestOf(effectClass: CalibrationEffectClass): string;

  /**
   * 某效果类的风险预算 α（证据只从校准器取，避免双源）。
   * @param effectClass 效果类。
   * @returns 该类 α。
   */
  alphaOf(effectClass: CalibrationEffectClass): number;

  /**
   * 最少校准单元数（快照记录携带，供离线复核下界）。
   * @returns 构造时注入的最小校准量。
   */
  minCalibrationOf(): number;

  /**
   * 校准快照（观测 + 离线复核入口）。
   * @returns 各类计数与整体摘要。
   */
  snapshot(): CalibrationSnapshot;
}
