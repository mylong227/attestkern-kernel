import type { EvalGateConfidenceIntervals } from '../../../contracts/ports/eval/evalGateConfidenceIntervals.ts';
import type { EvalGateTask } from '../../../contracts/ports/eval/evalGateTask.ts';
import { PassAtKEstimator } from './passAtKEstimator.ts';

/** 分层配对 bootstrap：保持各层样本量，输出 pass@k/pass^k 与成功差 95% 区间。 */
export class StratifiedBootstrapEstimator {
  private static readonly RESAMPLES = 1_000;
  private static readonly DEFAULT_SEED = 0x9e3779b9;

  private constructor() {}

  /** 对有效任务集合做确定性分层 bootstrap。 */
  public static estimate(
    tasks: readonly EvalGateTask[],
    k: number,
    seed: number = StratifiedBootstrapEstimator.DEFAULT_SEED,
  ): EvalGateConfidenceIntervals {
    if (tasks.length === 0 || !Number.isInteger(k) || k < 1) {
      return StratifiedBootstrapEstimator.empty();
    }
    const values = tasks.map((task) => StratifiedBootstrapEstimator.valuesOf(task, k));
    const point = StratifiedBootstrapEstimator.mean(values);
    if (tasks.length < 3) return point;
    const groups = StratifiedBootstrapEstimator.groupsOf(tasks, values);
    const random = StratifiedBootstrapEstimator.randomOf(seed);
    const samples: EvalGateConfidenceIntervals[] = [];
    for (let round = 0; round < StratifiedBootstrapEstimator.RESAMPLES; round += 1) {
      const picked: EvalGateConfidenceIntervals[] = [];
      for (const group of groups) {
        for (let i = 0; i < group.length; i += 1) {
          picked.push(group[Math.floor(random() * group.length)]!);
        }
      }
      samples.push(StratifiedBootstrapEstimator.mean(picked));
    }
    return StratifiedBootstrapEstimator.intervalOf(samples, point);
  }

  /** 单个任务的五个点值（全部复用 PassAtKEstimator 单一公式）。 */
  private static valuesOf(task: EvalGateTask, k: number): EvalGateConfidenceIntervals {
    const baseline = PassAtKEstimator.estimate(
      task.baseline.filter((value) => value === 1).length,
      task.baseline.length,
      k,
    );
    const candidate = PassAtKEstimator.estimate(
      task.candidate.filter((value) => value === 1).length,
      task.candidate.length,
      k,
    );
    const baselinePassAtK = baseline.passAtK;
    const candidatePassAtK = candidate.passAtK;
    const baselinePassPowK = baseline.passPowK;
    const candidatePassPowK = candidate.passPowK;
    const deltaRate = candidate.passAt1 - baseline.passAt1;
    return {
      baselinePassAtK: [baselinePassAtK, baselinePassAtK],
      candidatePassAtK: [candidatePassAtK, candidatePassAtK],
      baselinePassPowK: [baselinePassPowK, baselinePassPowK],
      candidatePassPowK: [candidatePassPowK, candidatePassPowK],
      deltaRate: [deltaRate, deltaRate],
    };
  }

  private static groupsOf(
    tasks: readonly EvalGateTask[],
    values: readonly EvalGateConfidenceIntervals[],
  ): readonly (readonly EvalGateConfidenceIntervals[])[] {
    const groups = new Map<string, EvalGateConfidenceIntervals[]>();
    for (let index = 0; index < tasks.length; index += 1) {
      const key = tasks[index]!.stratum?.trim() || 'all';
      const group = groups.get(key) ?? [];
      group.push(values[index]!);
      groups.set(key, group);
    }
    return [...groups.values()];
  }

  private static mean(
    values: readonly EvalGateConfidenceIntervals[],
  ): EvalGateConfidenceIntervals {
    if (values.length === 0) return StratifiedBootstrapEstimator.empty();
    const averageOf = (pick: (value: EvalGateConfidenceIntervals) => number): readonly [number, number] => {
      const average = values.reduce((sum, value) => sum + pick(value), 0) / values.length;
      return [average, average];
    };
    return {
      baselinePassAtK: averageOf((value) => value.baselinePassAtK[0]),
      candidatePassAtK: averageOf((value) => value.candidatePassAtK[0]),
      baselinePassPowK: averageOf((value) => value.baselinePassPowK[0]),
      candidatePassPowK: averageOf((value) => value.candidatePassPowK[0]),
      deltaRate: averageOf((value) => value.deltaRate[0]),
    };
  }

  private static intervalOf(
    samples: readonly EvalGateConfidenceIntervals[],
    point: EvalGateConfidenceIntervals,
  ): EvalGateConfidenceIntervals {
    const at = (pick: (sample: EvalGateConfidenceIntervals) => number): readonly [number, number] => {
      const sorted = samples.map(pick).sort((left, right) => left - right);
      const low = sorted[Math.floor(0.025 * (sorted.length - 1))] ?? 0;
      const high = sorted[Math.ceil(0.975 * (sorted.length - 1))] ?? 0;
      return [Math.min(1, Math.max(0, low)), Math.min(1, Math.max(0, high))];
    };
    return {
      baselinePassAtK: at((sample) => sample.baselinePassAtK[0]),
      candidatePassAtK: at((sample) => sample.candidatePassAtK[0]),
      baselinePassPowK: at((sample) => sample.baselinePassPowK[0]),
      candidatePassPowK: at((sample) => sample.candidatePassPowK[0]),
      deltaRate: StratifiedBootstrapEstimator.deltaInterval(samples, point.deltaRate[0]),
    };
  }

  private static deltaInterval(
    samples: readonly EvalGateConfidenceIntervals[],
    point: number,
  ): readonly [number, number] {
    const sorted = samples.map((sample) => sample.deltaRate[0]).sort((left, right) => left - right);
    const low = sorted[Math.floor(0.025 * (sorted.length - 1))] ?? point;
    const high = sorted[Math.ceil(0.975 * (sorted.length - 1))] ?? point;
    return [Math.max(-1, low), Math.min(1, high)];
  }

  private static empty(): EvalGateConfidenceIntervals {
    return {
      baselinePassAtK: [0, 0],
      candidatePassAtK: [0, 0],
      baselinePassPowK: [0, 0],
      candidatePassPowK: [0, 0],
      deltaRate: [0, 0],
    };
  }

  private static randomOf(seed: number): () => number {
    let state = (Number.isFinite(seed) ? Math.trunc(seed) : StratifiedBootstrapEstimator.DEFAULT_SEED) >>> 0;
    return (): number => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 0x1_0000_0000;
    };
  }
}
