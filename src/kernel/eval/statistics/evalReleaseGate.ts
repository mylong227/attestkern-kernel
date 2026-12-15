import type { EvalGateOptions } from '../../../contracts/ports/eval/evalGateOptions.ts';
import type { EvalGateVerdict } from '../../../contracts/ports/eval/evalGateVerdict.ts';
import type { PairedSignificance } from '../../../contracts/ports/eval/pairedSignificance.ts';
import { PairedSignificanceTest } from './pairedSignificanceTest.ts';
import { PassAtKEstimator } from './passAtKEstimator.ts';

/**
 * 评测发布门禁：把基线与候选的同任务 0/1 结果收敛成 pass/conditional/fail/inconclusive。
 *
 * 判定顺序（fail-closed）：
 * 1. 输入非法或样本不足 → inconclusive；
 * 2. 候选显著更差 → fail；
 * 3. 候选显著更好 → pass；
 * 4. 差异不显著但候选 pass^k 无实质回退（>= 基线 - tolerance）→ pass；
 * 5. 其余 → conditional（有回退信号但未达显著，需人工或扩容复核）。
 */
export class EvalReleaseGate {
  /** 缺省阈值。 */
  private static readonly DEFAULT_K = 5;
  private static readonly DEFAULT_TOLERANCE = 0.02;

  /**
   * @param baseline 基线同任务 0/1 结果。
   * @param candidate 候选同任务 0/1 结果。
   * @param options 阈值覆盖（缺省走内核常量）。
   */
  public static evaluate(
    baseline: readonly number[],
    candidate: readonly number[],
    options: EvalGateOptions = {},
  ): EvalGateVerdict {
    const alpha = options.alpha ?? 0.05;
    const minimumN = options.minimumN ?? 20;
    const k = options.k ?? EvalReleaseGate.DEFAULT_K;
    const tolerance = options.tolerance ?? EvalReleaseGate.DEFAULT_TOLERANCE;
    const significance = PairedSignificanceTest.compare(baseline, candidate, alpha, minimumN);
    const baselinePassK = PassAtKEstimator.estimate(
      baseline.filter((v) => v === 1).length, baseline.length, k,
    ).passPowK;
    const candidatePassK = PassAtKEstimator.estimate(
      candidate.filter((v) => v === 1).length, candidate.length, k,
    ).passPowK;
    const { verdict, reasons } = EvalReleaseGate.decide(
      significance, candidatePassK, baselinePassK, tolerance,
    );
    return { verdict, reasons, candidatePassPowK: candidatePassK, baselinePassPowK: baselinePassK, significance };
  }

  /** 单一判定入口（保持 evaluate 方法体单一抽象层）。 */
  private static decide(
    sig: PairedSignificance,
    candidatePassK: number,
    baselinePassK: number,
    tolerance: number,
  ): { verdict: EvalGateVerdict['verdict']; reasons: readonly string[] } {
    if (sig.reasons.length > 0) return { verdict: 'inconclusive', reasons: sig.reasons };
    if (!sig.sufficient) return { verdict: 'inconclusive', reasons: ['INSUFFICIENT_SAMPLE'] };
    if (sig.significant && sig.delta < 0) return { verdict: 'fail', reasons: ['SIGNIFICANT_REGRESSION'] };
    if (sig.significant && sig.delta > 0) return { verdict: 'pass', reasons: ['SIGNIFICANT_IMPROVEMENT'] };
    if (candidatePassK >= baselinePassK - tolerance) return { verdict: 'pass', reasons: ['NO_MATERIAL_REGRESSION'] };
    return { verdict: 'conditional', reasons: ['UNSIGNIFICANT_REGRESSION'] };
  }
}
