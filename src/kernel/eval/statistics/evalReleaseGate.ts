import type { EvalGateOptions } from '../../../contracts/ports/eval/evalGateOptions.ts';
import type { EvalGateReport } from '../../../contracts/ports/eval/evalGateReport.ts';
import type { EvalGateTask } from '../../../contracts/ports/eval/evalGateTask.ts';
import type { EvalGateVerdict } from '../../../contracts/ports/eval/evalGateVerdict.ts';
import type { PairedSignificance } from '../../../contracts/ports/eval/pairedSignificance.ts';
import { PairedSignificanceTest } from './pairedSignificanceTest.ts';
import { PassAtKEstimator } from './passAtKEstimator.ts';
import { Shape } from '../../util/shapeGuard/shape.ts';

/**
 * 评测发布门禁：把每任务重复试验收敛成 pass/conditional/fail/inconclusive。
 *
 * 判定顺序（fail-closed）：
 * 1. 输入非法或样本不足 → inconclusive；
 * 2. 候选显著更差 → fail；
 * 3. 候选显著更好 → pass；
 * 4. 差异不显著但候选 pass@k 与 pass^k 均无实质回退（>= 基线 - tolerance）→ pass；
 * 5. 其余 → conditional（有回退信号但未达显著，需人工或扩容复核）。
 */
export class EvalReleaseGate {
  /** 缺省阈值。 */
  private static readonly DEFAULT_ALPHA = 0.05;
  private static readonly DEFAULT_K = 5;
  private static readonly DEFAULT_TOLERANCE = 0.02;
  private static readonly TASK_SHAPE = Shape.objectOf({
    baseline: Shape.arrayOf(Shape.isNumber),
    candidate: Shape.arrayOf(Shape.isNumber),
  });
  private static readonly HASH_SHAPE = Shape.matching(/^[a-f0-9]{64}$/u);
  private static readonly OPTIONS_SHAPE = Shape.objectOf({
    alpha: Shape.optional(Shape.isNumber),
    minimumN: Shape.optional(Shape.isNumber),
    k: Shape.optional(Shape.isNumber),
    tolerance: Shape.optional(Shape.isNumber),
  });
  private static readonly PROVENANCE_SHAPE = Shape.objectOf({
    baselineModel: Shape.matching(/\S/u),
    candidateModel: Shape.matching(/\S/u),
    harness: Shape.matching(/\S/u),
    containerDigest: EvalReleaseGate.HASH_SHAPE,
    seed: Shape.isInteger,
    publicDatasetDigest: EvalReleaseGate.HASH_SHAPE,
    heldOutDatasetDigest: EvalReleaseGate.HASH_SHAPE,
    budgetUsd: Shape.isNumber,
    candidateCostUsd: Shape.isNumber,
    maxP95WallMs: Shape.isNumber,
    p95WallMs: Shape.isNumber,
  });
  private static readonly REPORT_SHAPE = Shape.objectOf({
    version: Shape.literal(2),
    tasks: Shape.arrayOf(EvalReleaseGate.TASK_SHAPE),
    provenance: EvalReleaseGate.PROVENANCE_SHAPE,
  });

  /**
   * @param tasks 基线与候选的每任务重复试验。
   * @param options 阈值覆盖（缺省走内核常量）。
   */
  public static evaluate(
    tasks: readonly EvalGateTask[],
    options: EvalGateOptions = {},
  ): EvalGateVerdict {
    if (!Shape.isObject(options) || !EvalReleaseGate.OPTIONS_SHAPE(options)) {
      return EvalReleaseGate.invalid('INVALID_OPTIONS', EvalReleaseGate.DEFAULT_ALPHA);
    }
    const alpha = options.alpha ?? EvalReleaseGate.DEFAULT_ALPHA;
    if (!Array.isArray(tasks) || !tasks.every((task) => EvalReleaseGate.TASK_SHAPE(task))) {
      return EvalReleaseGate.invalid('INVALID_SAMPLE', alpha);
    }
    const minimumN = options.minimumN ?? 20;
    const k = options.k ?? EvalReleaseGate.DEFAULT_K;
    const tolerance = options.tolerance ?? EvalReleaseGate.DEFAULT_TOLERANCE;
    if (tasks.length === 0) return EvalReleaseGate.invalid('EMPTY_SAMPLES', alpha);
    if (!Number.isInteger(k) || k < 1) return EvalReleaseGate.invalid('INVALID_K', alpha);
    if (!Number.isFinite(tolerance) || tolerance < 0 || tolerance > 1) {
      return EvalReleaseGate.invalid('INVALID_TOLERANCE', alpha);
    }
    if (!tasks.every((task) => EvalReleaseGate.validTask(task))) {
      return EvalReleaseGate.invalid('INVALID_SAMPLE', alpha);
    }
    if (tasks.some((task) => task.baseline.length < k || task.candidate.length < k)) {
      return EvalReleaseGate.invalid('INSUFFICIENT_REPETITIONS', alpha);
    }
    const baselineRates = tasks.map((task) => EvalReleaseGate.rateOf(task.baseline));
    const candidateRates = tasks.map((task) => EvalReleaseGate.rateOf(task.candidate));
    const significance = PairedSignificanceTest.compareRates(baselineRates, candidateRates, alpha, minimumN);
    const baselinePassAtK = EvalReleaseGate.average(tasks, 'baseline', k, false);
    const candidatePassAtK = EvalReleaseGate.average(tasks, 'candidate', k, false);
    const baselinePassPowK = EvalReleaseGate.average(tasks, 'baseline', k, true);
    const candidatePassPowK = EvalReleaseGate.average(tasks, 'candidate', k, true);
    const { verdict, reasons } = EvalReleaseGate.decide(
      significance, candidatePassAtK, baselinePassAtK, candidatePassPowK, baselinePassPowK, tolerance,
    );
    return {
      verdict, reasons, candidatePassPowK, baselinePassPowK,
      candidatePassAtK, baselinePassAtK, significance,
    };
  }

  /**
   * 复核版本化发布报告：统计样本之外必须提供可复现来源、held-out 摘要与资源预算。
   * @param report 外部 JSON（不可信输入）。
   * @returns 发布门禁结论；复用公开集、预算超限或形状非法均不得 pass。
   */
  public static evaluateReport(report: unknown): EvalGateVerdict {
    if (!Shape.isObject(report) || !EvalReleaseGate.REPORT_SHAPE(report)) {
      return EvalReleaseGate.invalid('INVALID_REPORT', EvalReleaseGate.DEFAULT_ALPHA);
    }
    const value = report as EvalGateReport;
    const evaluated = EvalReleaseGate.evaluate(value.tasks, value.options);
    const provenance = value.provenance;
    if (provenance.budgetUsd < 0 || provenance.candidateCostUsd < 0 ||
        provenance.maxP95WallMs < 0 || provenance.p95WallMs < 0 || provenance.seed < 0) {
      return EvalReleaseGate.invalid('INVALID_PROVENANCE', evaluated.significance.alpha);
    }
    if (provenance.publicDatasetDigest === provenance.heldOutDatasetDigest) {
      return EvalReleaseGate.invalid('DATASET_REUSE', evaluated.significance.alpha);
    }
    if (evaluated.verdict === 'inconclusive') return evaluated;
    const budgetReasons: string[] = [];
    if (provenance.candidateCostUsd > provenance.budgetUsd) budgetReasons.push('COST_BUDGET_EXCEEDED');
    if (provenance.p95WallMs > provenance.maxP95WallMs) budgetReasons.push('LATENCY_BUDGET_EXCEEDED');
    if (budgetReasons.length === 0) return evaluated;
    return { ...evaluated, verdict: 'fail', reasons: [...evaluated.reasons, ...budgetReasons] };
  }

  /** 每个任务的两次实验都必须是非空、等长且严格 0/1。 */
  private static validTask(task: EvalGateTask): boolean {
    return task.baseline.length > 0 &&
      task.baseline.length === task.candidate.length &&
      [...task.baseline, ...task.candidate].every((value) => value === 0 || value === 1);
  }

  /** 单任务成功率。 */
  private static rateOf(runs: readonly number[]): number {
    return runs.filter((value) => value === 1).length / runs.length;
  }

  /** 跨任务平均 pass@k / pass^k（每任务单独估计后再等权平均）。 */
  private static average(
    tasks: readonly EvalGateTask[],
    side: 'baseline' | 'candidate',
    k: number,
    pow: boolean,
  ): number {
    const total = tasks.reduce((sum, task) => {
      const runs = task[side];
      const estimate = PassAtKEstimator.estimate(
        runs.filter((value) => value === 1).length,
        runs.length,
        k,
      );
      return sum + (pow ? estimate.passPowK : estimate.passAtK);
    }, 0);
    return total / tasks.length;
  }

  /** 非法/不足样本统一返回 inconclusive，绝不以 0 值冒充有效结论。 */
  private static invalid(reason: string, alpha: number): EvalGateVerdict {
    return {
      verdict: 'inconclusive',
      reasons: [reason],
      candidatePassPowK: 0,
      baselinePassPowK: 0,
      candidatePassAtK: 0,
      baselinePassAtK: 0,
      significance: {
        n: 0,
        totalPairs: 0,
        delta: 0,
        pValue: 1,
        alpha,
        significant: false,
        sufficient: false,
        reasons: [reason],
      },
    };
  }

  /** 单一判定入口（保持 evaluate 方法体单一抽象层）。 */
  private static decide(
    sig: PairedSignificance,
    candidatePassAtK: number,
    baselinePassAtK: number,
    candidatePassPowK: number,
    baselinePassPowK: number,
    tolerance: number,
  ): { verdict: EvalGateVerdict['verdict']; reasons: readonly string[] } {
    if (sig.reasons.length > 0) return { verdict: 'inconclusive', reasons: sig.reasons };
    if (!sig.sufficient) return { verdict: 'inconclusive', reasons: ['INSUFFICIENT_SAMPLE'] };
    if (sig.significant && sig.delta < 0) return { verdict: 'fail', reasons: ['SIGNIFICANT_REGRESSION'] };
    if (sig.significant && sig.delta > 0) {
      if (candidatePassAtK < baselinePassAtK - tolerance || candidatePassPowK < baselinePassPowK - tolerance) {
        return { verdict: 'conditional', reasons: ['SIGNIFICANT_IMPROVEMENT_WITH_RELIABILITY_REGRESSION'] };
      }
      return { verdict: 'pass', reasons: ['SIGNIFICANT_IMPROVEMENT'] };
    }
    if (candidatePassAtK >= baselinePassAtK - tolerance &&
      candidatePassPowK >= baselinePassPowK - tolerance) {
      return { verdict: 'pass', reasons: ['NO_MATERIAL_REGRESSION'] };
    }
    return { verdict: 'conditional', reasons: ['UNSIGNIFICANT_REGRESSION'] };
  }
}
