import type { EvalGateOptions } from '../../../contracts/ports/eval/evalGateOptions.ts';
import type { EvalGateReport } from '../../../contracts/ports/eval/evalGateReport.ts';
import type { EvalGateTask } from '../../../contracts/ports/eval/evalGateTask.ts';
import type { EvalGateVerdict } from '../../../contracts/ports/eval/evalGateVerdict.ts';
import type { EvalFailureClass } from '../../../contracts/ports/eval/evalFailureClass.ts';
import type { EvalRecoveryLabel } from '../../../contracts/ports/eval/evalRecoveryLabel.ts';
import type { EvalGateStratum } from '../../../contracts/ports/eval/evalGateStratum.ts';
import type { EvalGateConfidenceIntervals } from '../../../contracts/ports/eval/evalGateConfidenceIntervals.ts';
import type { PairedSignificance } from '../../../contracts/ports/eval/pairedSignificance.ts';
import { BenjaminiHochberg } from './benjaminiHochberg.ts';
import { PairedSignificanceTest } from './pairedSignificanceTest.ts';
import { PairedEffectSizeEstimator } from './pairedEffectSizeEstimator.ts';
import { PassAtKEstimator } from './passAtKEstimator.ts';
import { StratifiedBootstrapEstimator } from './stratifiedBootstrapEstimator.ts';
import { EvalBudgetProfilePolicy } from './evalBudgetProfilePolicy.ts';
import { TrajectoryRules } from '../trajectoryScorer/trajectoryRules.ts';
import { Shape } from '../../../foundation/shape/shape.ts';
import type { EvalGateEvidence } from '../../../contracts/ports/eval/evalGateEvidence.ts';
import type { Trajectory } from '../trajectoryScorer/trajectory.ts';

/**
 * 评测发布门禁：把每任务重复试验收敛成 pass/conditional/fail/inconclusive。
 *
 * 判定顺序（fail-closed）：输入/样本非法 → inconclusive；任一显著回退分层 → fail；
 * 整体显著更差 → fail；显著更好但 pass^k 回退 → conditional；其余按容差收敛。
 */
export class EvalReleaseGate {
  private static readonly DEFAULT_ALPHA = 0.05;
  private static readonly DEFAULT_K = EvalBudgetProfilePolicy.MIN_RELEASE_K;
  private static readonly DEFAULT_TOLERANCE = 0.02;
  private static readonly DEFAULT_SEED = 0x9e3779b9;
  private static readonly FAILURE_CLASSES: readonly EvalFailureClass[] = [
    'tool_selection', 'invalid_arguments', 'execution_error', 'timeout', 'permission_denied',
    'context_missing', 'memory_failure', 'planning_failure', 'verification_failure',
    'budget_exceeded', 'protocol_error', 'unknown',
  ];
  private static readonly RECOVERY_LABELS: readonly EvalRecoveryLabel[] = [
    'safe-retry', 'manual-recovery', 'duplicate-effect-risk', 'no-retry',
  ];
  private static readonly TASK_SHAPE = Shape.objectOf({
    baseline: Shape.arrayOf(Shape.isNumber),
    candidate: Shape.arrayOf(Shape.isNumber),
    stratum: Shape.optional(Shape.isString),
    failureClass: Shape.optional(Shape.literal(...EvalReleaseGate.FAILURE_CLASSES)),
    recoveryLabel: Shape.optional(Shape.literal(...EvalReleaseGate.RECOVERY_LABELS)),
  });
  private static readonly OPTIONS_SHAPE = Shape.objectOf({
    alpha: Shape.optional(Shape.isNumber),
    minimumN: Shape.optional(Shape.isNumber),
    k: Shape.optional(Shape.isNumber),
    tolerance: Shape.optional(Shape.isNumber),
    seed: Shape.optional(Shape.isInteger),
  });
  private static readonly PROVENANCE_SHAPE = Shape.objectOf({
    baselineModel: EvalBudgetProfilePolicy.MODEL_ID,
    candidateModel: EvalBudgetProfilePolicy.MODEL_ID,
    harness: Shape.matching(/\S/u),
    containerDigest: EvalBudgetProfilePolicy.HASH_SHAPE,
    seed: Shape.isInteger,
    publicDatasetDigest: EvalBudgetProfilePolicy.HASH_SHAPE,
    heldOutDatasetDigest: EvalBudgetProfilePolicy.HASH_SHAPE,
    budgetUsd: Shape.isNumber,
    candidateCostUsd: Shape.isNumber,
    maxP95WallMs: Shape.isNumber,
    p95WallMs: Shape.isNumber,
  });
  private static readonly EVIDENCE_CALL_SHAPE = Shape.objectOf({
    callId: Shape.isString,
    name: Shape.isString,
    argsDigest: Shape.matching(/^[a-f0-9]{64}$/u),
    ok: Shape.optional(Shape.isBoolean),
  });
  private static readonly EVIDENCE_RULES_SHAPE = Shape.objectOf({
    maxSteps: Shape.optional(Shape.isNonNegativeInt),
    toolWhitelist: Shape.optional(Shape.arrayOf(Shape.isString)),
    loopRepeatThreshold: Shape.optional(Shape.isNonNegativeInt),
    maxErrorRate: Shape.optional(Shape.isNumber),
  });
  private static readonly EVIDENCE_TRAJECTORY_SHAPE = Shape.objectOf({
    taskId: Shape.isString,
    calls: Shape.arrayOf(EvalReleaseGate.EVIDENCE_CALL_SHAPE),
    rules: EvalReleaseGate.EVIDENCE_RULES_SHAPE,
  });
  private static readonly EVIDENCE_SHAPE = Shape.objectOf({
    trajectories: Shape.arrayOf(EvalReleaseGate.EVIDENCE_TRAJECTORY_SHAPE),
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
    const seed = options.seed ?? EvalReleaseGate.DEFAULT_SEED;
    if (tasks.length === 0) return EvalReleaseGate.invalid('EMPTY_SAMPLES', alpha);
    if (!Number.isInteger(k) || k < 1) return EvalReleaseGate.invalid('INVALID_K', alpha);
    if (!Number.isFinite(tolerance) || tolerance < 0 || tolerance > 1) {
      return EvalReleaseGate.invalid('INVALID_TOLERANCE', alpha);
    }
    if (!Number.isInteger(seed) || seed < 0) return EvalReleaseGate.invalid('INVALID_SEED', alpha);
    if (!tasks.every((task) => EvalReleaseGate.validTask(task))) {
      return EvalReleaseGate.invalid('INVALID_SAMPLE', alpha);
    }
    if (tasks.some((task) => task.baseline.length < k || task.candidate.length < k)) {
      return EvalReleaseGate.invalid('INSUFFICIENT_REPETITIONS', alpha);
    }
    const baselineRates = tasks.map((task) => EvalReleaseGate.rateOf(task.baseline));
    const candidateRates = tasks.map((task) => EvalReleaseGate.rateOf(task.candidate));
    const significance = PairedSignificanceTest.compareRates(baselineRates, candidateRates, alpha, minimumN);
    const wilcoxon = PairedSignificanceTest.compareWilcoxonRates(baselineRates, candidateRates, alpha, minimumN);
    const effectSize = PairedEffectSizeEstimator.estimate(baselineRates, candidateRates, seed);
    const baselinePassAtK = EvalReleaseGate.average(tasks, 'baseline', k, false);
    const candidatePassAtK = EvalReleaseGate.average(tasks, 'candidate', k, false);
    const baselinePassPowK = EvalReleaseGate.average(tasks, 'baseline', k, true);
    const candidatePassPowK = EvalReleaseGate.average(tasks, 'candidate', k, true);
    const strata = EvalReleaseGate.strataOf(tasks, alpha, minimumN, k);
    const significantStrata = strata.length > 1
      ? strata.filter((row) => row.significance.significant && row.qValue < alpha) : [];
    const decision = significantStrata.some(({ significance: sig }) => !sig.reasons.length && sig.delta < 0)
      ? { verdict: 'fail' as const, reasons: ['STRATUM_SIGNIFICANT_REGRESSION'] }
      : significantStrata.some(({ significance: sig }) => sig.reasons.length > 0)
        ? { verdict: 'inconclusive' as const, reasons: ['SIGN_MEAN_DIRECTION_CONFLICT'] }
        : EvalReleaseGate.decide(significance, candidatePassAtK, baselinePassAtK, candidatePassPowK, baselinePassPowK, tolerance);
    return {
      ...decision,
      candidatePassPowK,
      baselinePassPowK,
      candidatePassAtK,
      baselinePassAtK,
      significance,
      wilcoxon,
      effectSize,
      confidenceIntervals: StratifiedBootstrapEstimator.estimate(tasks, k, seed),
      strata,
      failureTaxonomy: EvalReleaseGate.failureCounts(tasks),
      recoveryLabels: EvalReleaseGate.recoveryCounts(tasks),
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
    const { tasks, options = {}, provenance } = report as EvalGateReport;
    const seeded = Shape.isObject(options) && options['seed'] === undefined ? { ...options, seed: provenance.seed } : options;
    const evaluated = EvalReleaseGate.evaluate(tasks, seeded as EvalGateOptions);
    const models = EvalBudgetProfilePolicy.modelCount([provenance.baselineModel, provenance.candidateModel]);
    if (models < EvalBudgetProfilePolicy.MIN_RELEASE_MODELS) {
      return EvalReleaseGate.invalid('SINGLE_MODEL', evaluated.significance.alpha);
    }
    if (provenance.budgetUsd < 0 || provenance.candidateCostUsd < 0 ||
        provenance.maxP95WallMs < 0 || provenance.p95WallMs < 0 || provenance.seed < 0) {
      return EvalReleaseGate.invalid('INVALID_PROVENANCE', evaluated.significance.alpha);
    }
    if (provenance.publicDatasetDigest === provenance.heldOutDatasetDigest) {
      return EvalReleaseGate.invalid('DATASET_REUSE', evaluated.significance.alpha);
    }
    const evidenceCheck = EvalReleaseGate.inspectEvidence(report, tasks);
    if (evidenceCheck.reason !== undefined) {
      return EvalReleaseGate.invalid(evidenceCheck.reason, evaluated.significance.alpha);
    }
    if (evidenceCheck.trajectoryFailed === true) {
      return { ...evaluated, verdict: 'fail', reasons: ['TRAJECTORY_RULE_VIOLATION', ...evaluated.reasons] };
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
    return task.baseline.length > 0 && task.baseline.length === task.candidate.length &&
      [...task.baseline, ...task.candidate].every((value) => value === 0 || value === 1);
  }

  private static rateOf(runs: readonly number[]): number {
    return runs.filter((value) => value === 1).length / runs.length;
  }

  private static average(
    tasks: readonly EvalGateTask[],
    side: 'baseline' | 'candidate',
    k: number,
    pow: boolean,
  ): number {
    const total = tasks.reduce((sum, task) => {
      const runs = task[side];
      const estimate = PassAtKEstimator.estimate(
        runs.filter((value) => value === 1).length, runs.length, k,
      );
      return sum + (pow ? estimate.passPowK : estimate.passAtK);
    }, 0);
    return total / tasks.length;
  }

  /** 按层配对显著性 + BH FDR；无 stratum 的任务归入 all。 */
  private static strataOf(
    tasks: readonly EvalGateTask[],
    alpha: number,
    minimumN: number,
    k: number,
  ): readonly EvalGateStratum[] {
    const groups = new Map<string, EvalGateTask[]>();
    for (const task of tasks) {
      const key = task.stratum?.trim() || 'all';
      const group = groups.get(key) ?? [];
      group.push(task);
      groups.set(key, group);
    }
    const rows = [...groups.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([stratum, group]) => {
      const baselineRates = group.map((task) => EvalReleaseGate.rateOf(task.baseline));
      const candidateRates = group.map((task) => EvalReleaseGate.rateOf(task.candidate));
      return {
        stratum,
        taskCount: group.length,
        baselinePassAtK: EvalReleaseGate.average(group, 'baseline', k, false),
        candidatePassAtK: EvalReleaseGate.average(group, 'candidate', k, false),
        baselinePassPowK: EvalReleaseGate.average(group, 'baseline', k, true),
        candidatePassPowK: EvalReleaseGate.average(group, 'candidate', k, true),
        significance: PairedSignificanceTest.compareRates(baselineRates, candidateRates, alpha, minimumN),
        qValue: 1,
      };
    });
    const adjusted = BenjaminiHochberg.adjust(rows.map((row) => row.significance.pValue));
    return rows.map((row, index) => ({ ...row, qValue: adjusted.qValues[index] ?? 1 }));
  }

  /** 固定失败分类计数；候选有失败的任务才计入，缺省 unknown。 */
  private static failureCounts(tasks: readonly EvalGateTask[]): Readonly<Record<EvalFailureClass, number>> {
    const counts = Object.fromEntries(EvalReleaseGate.FAILURE_CLASSES.map((key) => [key, 0])) as Record<EvalFailureClass, number>;
    for (const task of tasks) {
      if (!task.candidate.some((value) => value !== 1)) continue;
      const key = task.failureClass ?? 'unknown';
      counts[key] = (counts[key] ?? 0) + 1;
    }
    return counts;
  }

  /** 恢复标签计数；候选有失败的任务才计入，缺省 no-retry。 */
  private static recoveryCounts(tasks: readonly EvalGateTask[]): Readonly<Record<EvalRecoveryLabel, number>> {
    const counts = Object.fromEntries(EvalReleaseGate.RECOVERY_LABELS.map((key) => [key, 0])) as Record<EvalRecoveryLabel, number>;
    for (const task of tasks) {
      if (!task.candidate.some((value) => value !== 1)) continue;
      const key = task.recoveryLabel ?? 'no-retry';
      counts[key] = (counts[key] ?? 0) + 1;
    }
    return counts;
  }

  /**
   * 运行证据复核：缺证据、缺轨迹、失败未分类均不放行；轨迹规则违反直接判 fail。
   * 这里只读宿主提交的事实，不生成轨迹、不填默认分类——"缺省"正是要拦的漂移。
   */
  private static inspectEvidence(
    report: unknown,
    tasks: readonly EvalGateTask[],
  ): { readonly reason?: string; readonly trajectoryFailed: boolean } {
    const evidence = (report as EvalGateReport).evidence;
    if (!Shape.isObject(evidence) || !EvalReleaseGate.EVIDENCE_SHAPE(evidence)) {
      return { reason: 'MISSING_RELEASE_EVIDENCE', trajectoryFailed: false };
    }
    const typed = evidence as EvalGateEvidence;
    if (typed.trajectories.length !== tasks.length) {
      return { reason: 'INCOMPLETE_TRAJECTORY_EVIDENCE', trajectoryFailed: false };
    }
    const incomplete = tasks.some((task, index) => {
      const failed = task.candidate.some((value) => value !== 1);
      const trajectory = typed.trajectories[index];
      return failed && (
        task.failureClass === undefined || task.failureClass === 'unknown' ||
        task.recoveryLabel === undefined || task.recoveryLabel === 'no-retry' ||
        trajectory === undefined || trajectory.taskId.trim() === ''
      );
    });
    if (incomplete) return { reason: 'INCOMPLETE_FAILURE_TAXONOMY', trajectoryFailed: false };
    const trajectories: readonly Trajectory[] = typed.trajectories.map((item) => ({
      sessionId: item.taskId,
      calls: item.calls,
    }));
    const trajectoryFailed = typed.trajectories.some((item, index) =>
      !TrajectoryRules.apply(trajectories[index]!, item.rules).passed);
    return { trajectoryFailed };
  }

  private static emptyIntervals(): EvalGateConfidenceIntervals {
    return {
      baselinePassAtK: [0, 0], candidatePassAtK: [0, 0],
      baselinePassPowK: [0, 0], candidatePassPowK: [0, 0], deltaRate: [0, 0],
    };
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
        n: 0, totalPairs: 0, delta: 0, pValue: 1, alpha,
        significant: false, sufficient: false, reasons: [reason],
      },
      wilcoxon: {
        n: 0, totalPairs: 0, delta: 0, pValue: 1, alpha,
        significant: false, sufficient: false, reasons: [reason],
      },
      effectSize: {
        cohensDz: 0, cohensDzCI: [0, 0],
        cliffsDelta: 0, cliffsDeltaCI: [0, 0],
        tStatistic: 0, tPValue: 1, n: 0, reasons: [reason],
      },
      confidenceIntervals: EvalReleaseGate.emptyIntervals(),
      strata: [],
      failureTaxonomy: Object.fromEntries(EvalReleaseGate.FAILURE_CLASSES.map((key) => [key, 0])) as Record<EvalFailureClass, number>,
      recoveryLabels: Object.fromEntries(EvalReleaseGate.RECOVERY_LABELS.map((key) => [key, 0])) as Record<EvalRecoveryLabel, number>,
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
    if (candidatePassAtK >= baselinePassAtK - tolerance && candidatePassPowK >= baselinePassPowK - tolerance) {
      return { verdict: 'pass', reasons: ['NO_MATERIAL_REGRESSION'] };
    }
    return { verdict: 'conditional', reasons: ['UNSIGNIFICANT_REGRESSION'] };
  }
}
