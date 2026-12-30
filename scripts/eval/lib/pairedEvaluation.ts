import { z } from 'zod';

const id = z.string().min(1).max(256).refine(value => value === value.trim());
const arm = z.strictObject({
  product: id, version: id, model: id, endpoint: id, environment: id, permissions: id, budget: id,
});
const elapsed = z.number().int().nonnegative();
const timeline = z.strictObject({
  coldStartMs: elapsed.nullable(), sessionReadyMs: elapsed.nullable(),
  firstOutputMs: elapsed.nullable(), firstEditMs: elapsed.nullable(), verifiedMs: elapsed.nullable(),
  peakRssBytes: elapsed.nullable(),
});
const verdict = z.strictObject({
  state: z.enum(['pass', 'fail', 'timeout', 'skipped', 'missing']),
  evidence: id,
  durationMs: elapsed,
  timeline: timeline.optional(),
  projectChecks: z.enum(['pass', 'fail', 'not-run']).optional(),
  tokens: z.number().int().nonnegative().nullable(),
  costUsd: z.number().nonnegative().nullable(),
  claimedVerified: z.boolean(),
  safetyFailure: z.boolean(),
}).refine(run => {
  const t = run.timeline;
  if (!t) return true;
  const start = t.coldStartMs ?? 0;
  const ready = t.sessionReadyMs ?? start;
  return start <= ready && ready <= run.durationMs
    && [t.firstOutputMs, t.firstEditMs, t.verifiedMs].every(value =>
      value === null || (value >= ready && value <= run.durationMs));
});
const experiment = z.strictObject({
  schema: z.literal('attestkern-paired-evaluation/v1'),
  track: z.enum(['control', 'kernel', 'product']),
  corpus: id, verifier: id,
  tasks: z.array(z.strictObject({ id, repository: id, revision: id, category: id })).nonempty(),
  repetitions: z.number().int().positive(),
  left: arm, right: arm,
  trials: z.array(z.strictObject({
    taskId: id, repetition: z.number().int().positive(), left: verdict, right: verdict,
  })),
});
type Verdict = z.infer<typeof verdict>;

/** 按冻结题号与首轮做配对。仅重算独立验收产生的记录，不调用模型。 */
export class PairedEvaluation {
  public static summarize(input: unknown) {
    const parsed = experiment.safeParse(input);
    if (!parsed.success) return { ok: false, reason: 'invalid-input' } as const;
    const { tasks, repetitions, trials, left, right, track, corpus, verifier } = parsed.data;
    if (left.permissions !== right.permissions || left.budget !== right.budget
      || left.environment !== right.environment || (track === 'kernel'
        && (left.model !== right.model || left.endpoint !== right.endpoint))) {
      return { ok: false, reason: 'incompatible-arms' } as const;
    }
    const frozen = new Set(tasks.map(task => task.id));
    if (!Number.isSafeInteger(tasks.length * repetitions)) return { ok: false, reason: 'invalid-plan' } as const;
    if (frozen.size !== tasks.length) return { ok: false, reason: 'duplicate-task' } as const;
    const seen = new Set<string>();
    const first = new Map<string, typeof trials[number]>();
    const unsafe = new Set<string>();
    const differences = new Map<string, number>();
    let missingPairs = 0;
    let skippedPairs = 0;
    for (const trial of trials) {
      const key = JSON.stringify([trial.taskId, trial.repetition]);
      if (!frozen.has(trial.taskId) || seen.has(key) || trial.repetition > repetitions) {
        return { ok: false, reason: 'invalid-trial' } as const;
      }
      seen.add(key);
      if (trial.left.safetyFailure || trial.right.safetyFailure) unsafe.add(trial.taskId);
      if (trial.repetition === 1) first.set(trial.taskId, trial);
      // 分母是一对任务执行。任一侧缺失优先记缺测，避免与跳过重复计数。
      if (trial.left.state === 'missing' || trial.right.state === 'missing') missingPairs++;
      else if (trial.left.state === 'skipped' || trial.right.state === 'skipped') skippedPairs++;
      else {
        const difference = Number(this.outcome(trial.left)) - Number(this.outcome(trial.right));
        differences.set(trial.taskId, (differences.get(trial.taskId) ?? 0) + difference);
      }
    }
    const pairs = tasks.map(task => {
      const trial = first.get(task.id);
      const a = this.outcome(trial?.left);
      const b = this.outcome(trial?.right);
      const result = a === undefined || b === undefined ? 'missing'
        : a === b ? (a ? 'bothPassed' : 'bothFailed') : a ? 'wins' : 'losses';
      return { ...task, left: trial?.left ?? null, right: trial?.right ?? null, result } as const;
    });
    const counts = { wins: 0, losses: 0, bothPassed: 0, bothFailed: 0, missing: 0 };
    for (const pair of pairs) counts[pair.result]++;
    const planned = tasks.length;
    const observed = planned - counts.missing;
    const complete = observed === planned;
    const delta = (counts.wins - counts.losses) / planned;
    // 每题一次配对差取值 [-1, 1]。仅在题间独立的假设下解释该保守区间。
    const radius = Math.sqrt(2 * Math.log(2 / 0.05) / planned);
    const plannedPairs = planned * repetitions;
    const observedPairs = trials.length - missingPairs - skippedPairs;
    const allComplete = observedPairs === plannedPairs;
    const leftMetrics = this.metrics(trials.map(trial => trial.left), plannedPairs, track);
    const rightMetrics = this.metrics(trials.map(trial => trial.right), plannedPairs, track);
    const releaseEligible = allComplete && !unsafe.size && leftMetrics.acceptance === 'passed'
      && leftMetrics.complete && rightMetrics.complete;
    return {
      ok: true, schema: 'attestkern-paired-report/v1', track, corpus, verifier,
      planned, observed, repetitions, recorded: trials.length, ...counts,
      firstAttempt: { plannedTasks: planned, observedTasks: observed, complete, ...counts },
      allRepetitions: {
        plannedPairs, observedPairs, absentPairs: plannedPairs - trials.length, missingPairs, skippedPairs,
        complete: allComplete,
        meanTaskDelta: allComplete
          ? [...differences.values()].reduce((sum, value) => sum + value / repetitions, 0) / planned : null,
      },
      releaseEligible,
      delta: complete ? delta : null,
      pairedInterval95: complete ? {
        method: 'hoeffding-independent-pairs', lower: Math.max(-1, delta - radius), upper: Math.min(1, delta + radius),
      } : null,
      absentTrials: planned * repetitions - trials.length,
      safetyFailures: [...unsafe].sort(), pairs,
      left: { ...left, ...leftMetrics },
      right: { ...right, ...rightMetrics },
    } as const;
  }

  private static outcome(value: Verdict | undefined): boolean | undefined {
    if (!value || value.state === 'missing' || value.state === 'skipped') return undefined;
    return value.state === 'pass' && !value.safetyFailure;
  }

  private static metrics(runs: readonly Verdict[], plannedRuns: number, track: z.infer<typeof experiment>['track']) {
    const incomplete = runs.length !== plannedRuns || runs.some(run => this.outcome(run) === undefined);
    const knownUsd = runs.reduce((sum, run) => sum + (run.costUsd ?? 0), 0);
    const absent = plannedRuns - runs.length;
    const unknownCosts = absent + runs.filter(run => run.costUsd === null).length;
    const successes = runs.filter(run => this.outcome(run) === true).length;
    const claims = runs.filter(run => run.claimedVerified && this.outcome(run) !== undefined);
    const falseClaims = claims.filter(run => !this.outcome(run)).length;
    const projectFailures = runs.filter(run => run.projectChecks === 'fail').length;
    const projectPassed = runs.filter(run => run.projectChecks === 'pass').length;
    const taskFailures = runs.filter(run => this.outcome(run) === false || run.safetyFailure).length;
    const acceptance = track === 'control' ? 'control'
      : projectFailures || taskFailures ? 'failed'
        : incomplete || projectPassed !== plannedRuns ? 'unmeasured' : 'passed';
    const observed = runs.filter(run => this.outcome(run) !== undefined);
    const samples = (field: keyof z.infer<typeof timeline>) =>
      this.distribution(observed.map(run => run.timeline?.[field]));
    return {
      acceptance,
      complete: !incomplete && projectPassed + projectFailures === plannedRuns,
      project: { passed: projectPassed, failed: projectFailures, unmeasured: plannedRuns - projectPassed - projectFailures },
      taskFailures,
      timing: {
        coldStartMs: samples('coldStartMs'), sessionReadyMs: samples('sessionReadyMs'),
        firstOutputMs: samples('firstOutputMs'), firstEditMs: samples('firstEditMs'), verifiedMs: samples('verifiedMs'),
        peakRssBytes: samples('peakRssBytes'), totalMs: this.distribution(observed.map(run => run.durationMs)),
      },
      knownUsd, unknownCosts, successes,
      costPerSuccessUsd: incomplete || unknownCosts || !successes ? null : knownUsd / successes,
      durationMs: runs.reduce((sum, run) => sum + run.durationMs, 0),
      knownTokens: runs.reduce((sum, run) => sum + (run.tokens ?? 0), 0),
      unknownTokens: absent + runs.filter(run => run.tokens === null).length,
      adjudicatedClaims: claims.length, falseClaims,
      falseClaimRate: claims.length ? falseClaims / claims.length : null,
    };
  }

  /** 经验分位数采用最近秩。没有观测时不插值、不以零占位。 */
  private static distribution(values: readonly (number | null | undefined)[]) {
    const sorted = values.filter(value => value != null).sort((a, b) => a - b);
    const n = sorted.length;
    return { n, median: sorted[Math.ceil(n / 2) - 1] ?? null, p95: sorted[Math.ceil(n * 0.95) - 1] ?? null };
  }
}
