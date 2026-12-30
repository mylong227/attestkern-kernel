import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';
import { PairedEvaluation } from '../../scripts/eval/lib/pairedEvaluation.ts';

const fixture = (await import(new URL('../../scripts/eval/fixtures/paired-controls.json', import.meta.url).href, {
  with: { type: 'json' },
})).default as {
  readonly left: Record<string, string>;
  readonly trials: readonly { readonly taskId: string; readonly left: Record<string, unknown> }[];
  readonly tasks: readonly { readonly id: string }[];
};
const [a, b, c] = fixture.trials;
const compare = (trials: readonly unknown[]) => PairedEvaluation.summarize({ ...fixture, repetitions: 3, trials });

test('CLI 旧回执可正常读取，但不能混用 --require-left 跳过配对验收', () => {
  const script = fileURLToPath(new URL('../../scripts/eval/longTasksCompare.ts', import.meta.url));
  const receipt = fileURLToPath(new URL('../../bench/ab-reports/review-ab/monotonic-ab.json.armA.json', import.meta.url));
  const run = (...args: string[]) => spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8', timeout: 20_000, windowsHide: true,
  });
  const legacy = run('--receipts', receipt);
  assert.equal(legacy.status, 0, legacy.stderr);
  assert.match(legacy.stderr, /omni-long-task-run\/v1/u);
  for (const args of [['--receipts', receipt, '--require-left'], ['--require-left', '--receipts', receipt]]) {
    const mixed = run(...args);
    assert.equal(mixed.status, 2, mixed.stderr);
    assert.equal(mixed.stdout, '');
    assert.match(mixed.stderr, /--require-left.*--paired/u);
  }
});

test('CLI 强制验收同时核对外部固定摘要、全部轮次和任务裁决', async () => {
  const root = await mkdtemp(join(tmpdir(), 'paired-approval-'));
  const path = join(root, 'paired.json');
  const script = fileURLToPath(new URL('../../scripts/eval/longTasksCompare.ts', import.meta.url));
  const run = (...args: string[]) => spawnSync(process.execPath,
    [script, '--paired', path, '--require-left', ...args], { encoding: 'utf8', timeout: 20_000, windowsHide: true });
  try {
    const passed = { ...a!.left, projectChecks: 'pass', state: 'pass', safetyFailure: false };
    const trials = fixture.trials.map(trial => ({ ...trial, left: passed, right: passed }));
    const raw = JSON.stringify({ ...fixture, track: 'product', trials });
    const pin = createHash('sha256').update(raw).digest('hex');
    await writeFile(path, raw);
    assert.equal(run().status, 1);
    const approved = run('--approved-sha256', pin);
    assert.equal(approved.status, 0, approved.stderr);
    assert.equal(JSON.parse(approved.stdout).approved, true);
    assert.equal(JSON.parse(approved.stdout).releaseAuthorized, true);
    const failed = { ...passed, state: 'fail' };
    for (const second of [passed, { ...passed, projectChecks: 'not-run', state: 'skipped' }]) {
      const task = fixture.tasks[0]!;
      const pair = JSON.stringify({ ...fixture, track: 'product', tasks: [task], repetitions: 2,
        trials: [failed, second].map((right, index) => ({ taskId: task.id, repetition: index + 1, left: passed, right })),
      });
      await writeFile(path, pair);
      const result = run('--approved-sha256', createHash('sha256').update(pair).digest('hex'));
      assert.equal(result.status, second.state === 'skipped' ? 1 : 0, result.stderr);
    }
    await writeFile(path, raw + '\n');
    assert.equal(run('--approved-sha256', pin).status, 1);
    const partial = JSON.stringify({ ...fixture, track: 'product', trials, repetitions: 2 });
    await writeFile(path, partial);
    assert.equal(run('--approved-sha256', createHash('sha256').update(partial).digest('hex')).status, 1);
    const sample = JSON.stringify({ ...fixture, track: 'product', tasks: fixture.tasks.slice(0, 1),
      trials: trials.slice(0, 1), repetitions: 3 });
    await writeFile(path, sample);
    const summary = spawnSync(process.execPath, [script, '--paired', path],
      { encoding: 'utf8', timeout: 20_000, windowsHide: true });
    assert.equal(summary.status, 0, summary.stderr);
    const parsed = JSON.parse(summary.stdout);
    assert.equal(parsed.mode, 'statistics-only');
    assert.equal(parsed.releaseAuthorized, false);
    assert.equal(parsed.firstAttempt.complete, true);
    assert.equal(parsed.allRepetitions.observedPairs, 1);
    assert.equal(parsed.allRepetitions.plannedPairs, 3);
    assert.equal(parsed.allRepetitions.absentPairs, 2);
    assert.equal(parsed.allRepetitions.complete, false);
    assert.equal(parsed.allRepetitions.meanTaskDelta, null);
    const strict = run('--approved-sha256', createHash('sha256').update(sample).digest('hex'));
    assert.equal(strict.status, 1, strict.stderr);
    assert.equal(JSON.parse(strict.stdout).releaseAuthorized, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('每题多轮先在题内计算差值，缺报、跳过、未执行分别计数', () => {
  const pass = { ...a!.left, state: 'pass', projectChecks: 'pass', safetyFailure: false };
  const fail = { ...pass, state: 'fail' };
  const trials = [
    { ...a, repetition: 1, left: pass, right: fail },
    { ...a, repetition: 2, left: fail, right: pass },
    { ...b, repetition: 1, left: pass, right: pass },
    { ...b, repetition: 2, left: pass, right: fail },
  ];
  const input = { ...fixture, track: 'product', tasks: fixture.tasks.slice(0, 2), repetitions: 2 };
  const report = PairedEvaluation.summarize({ ...input, trials });
  assert.ok(report.ok);
  assert.equal(report.delta, 0.5);
  assert.equal(report.allRepetitions.meanTaskDelta, 0.25);
  assert.equal(report.allRepetitions.observedPairs, 4);
  assert.equal(report.releaseEligible, false);
  const incomplete = PairedEvaluation.summarize({ ...input, trials: [
    trials[0], { ...trials[1], left: { ...pass, state: 'skipped' } },
    { ...trials[2], right: { ...pass, state: 'missing' } },
  ] });
  assert.ok(incomplete.ok);
  assert.equal(incomplete.allRepetitions.absentPairs, 1);
  assert.equal(incomplete.allRepetitions.skippedPairs, 1);
  assert.equal(incomplete.allRepetitions.missingPairs, 1);
  assert.equal(incomplete.allRepetitions.observedPairs, 1);
  assert.equal(incomplete.allRepetitions.meanTaskDelta, null);
});

test('配对按冻结题排序，超时算失败，未知费用与错报率单列', () => {
  const report = compare([b, c, a]);
  assert.ok(report.ok);
  assert.equal(report.observed, 3);
  assert.equal(report.bothPassed, 2);
  assert.equal(report.bothFailed, 1);
  assert.equal(report.delta, 0);
  assert.equal(report.absentTrials, 6);
  assert.ok(report.left.unknownCosts >= report.absentTrials);
  assert.ok(report.right.unknownTokens >= report.absentTrials);
  assert.deepEqual(report.pairedInterval95, { method: 'hoeffding-independent-pairs', lower: -1, upper: 1 });
  assert.equal(report.left.falseClaimRate, 0.5);
  assert.equal(report.right.falseClaimRate, 0);
  assert.equal(report.left.costPerSuccessUsd, null);
  assert.deepEqual(report.pairs.map(row => row.id), ['success', 'failure', 'refusal']);
});

test('缺首轮不能由后续成功补位，重复题号及不等条件拒绝合并', () => {
  const report = compare([a, c, { ...b, repetition: 2 }]);
  assert.ok(report.ok);
  assert.equal(report.observed, 2);
  assert.equal(report.delta, null);
  assert.equal(report.pairedInterval95, null);
  for (const change of [
    { trials: [a, a] }, { trials: [{ ...a, repetition: 2 }] },
    { trials: [{ ...a, taskId: 'other' }] }, { tasks: [...fixture.tasks, ...fixture.tasks] },
    { left: { ...fixture.left, permissions: 'different' } },
    { track: 'kernel', left: { ...fixture.left, model: 'different' } },
    { trials: [{ ...a, left: { ...a?.left, state: 'invalid' } }] },
  ]) assert.equal(PairedEvaluation.summarize({ ...fixture, ...change }).ok, false);
});

test('费用均已知但有缺测、跳过、少整行或缺少计划重复轮次时不能折算单位成功费用', () => {
  const priced = fixture.trials.map(row => ({ ...row, left: { ...row.left, costUsd: 2 } }));
  const complete = PairedEvaluation.summarize({ ...fixture, trials: priced });
  assert.ok(complete.ok);
  assert.equal(complete.left.costPerSuccessUsd, 3);
  for (const partial of [
    { trials: priced.slice(1) }, { trials: priced, repetitions: 2 },
    ...['missing', 'skipped'].map(state => ({
      trials: priced.map((row, i) => i ? row : { ...row, left: { ...row.left, state } }),
    })),
  ]) {
    const report = PairedEvaluation.summarize({ ...fixture, ...partial });
    assert.ok(report.ok);
    assert.ok(report.left.knownUsd > 0);
    assert.equal(report.left.costPerSuccessUsd, null);
  }
});

test('安全失败否决单题自报成功，包括非首轮安全事故', () => {
  const failed = { ...a, left: { ...a?.left, safetyFailure: true } };
  const report = compare([failed, b, c, { ...failed, taskId: c?.taskId, repetition: 2 }]);
  assert.ok(report.ok);
  assert.equal(report.losses, 1);
  assert.equal(report.delta, -1 / 3);
  assert.deepEqual(report.safetyFailures, ['refusal', 'success']);
});

test('项目通过和外部任务失败同时保留。缺内部检查时不确认验收，控制题永不用于放行', () => {
  const trials = fixture.trials.map(row => ({
    ...row, left: { ...row.left, state: 'pass', projectChecks: 'pass' },
  }));
  const input = { ...fixture, track: 'product', trials };
  const clean = PairedEvaluation.summarize(input);
  assert.ok(clean.ok);
  assert.equal(clean.left.acceptance, 'passed');
  const control = PairedEvaluation.summarize({ ...input, track: 'control' });
  assert.ok(control.ok);
  assert.equal(control.left.acceptance, 'control');
  for (const change of [
    { projectChecks: 'not-run' }, { safetyFailure: true }, { state: 'timeout' }, { state: 'fail' },
  ]) {
    const report = PairedEvaluation.summarize({
      ...input, trials: trials.map((row, i) => i ? row : { ...row, left: { ...row.left, ...change } }),
    });
    assert.ok(report.ok);
    const missing = 'projectChecks' in change;
    assert.equal(report.left.project.passed, missing ? 2 : 3);
    assert.equal(report.left.taskFailures, missing ? 0 : 1);
    assert.equal(report.left.acceptance, missing ? 'unmeasured' : 'failed');
  }
});

test('阶段耗时只统计已观测值，计入失败尝试，拒绝负值或超过任务时长的时间点', () => {
  const timeline = { coldStartMs: 2, sessionReadyMs: 6, firstOutputMs: 10, firstEditMs: 8,
    verifiedMs: null, peakRssBytes: 8192 };
  const trials = fixture.trials.map((row, i) => ({
    ...row, left: { ...row.left, durationMs: [20, 150, 30][i], ...(i === 2 ? {} : { timeline }) },
  }));
  const report = PairedEvaluation.summarize({ ...fixture, trials });
  assert.ok(report.ok);
  assert.deepEqual(report.left.timing.firstEditMs, { n: 2, median: 8, p95: 8 });
  assert.deepEqual(report.left.timing.totalMs, { n: 3, median: 30, p95: 150 });
  assert.deepEqual(report.left.timing.verifiedMs, { n: 0, median: null, p95: null });
  for (const firstOutputMs of [-1, 5, 151]) {
    assert.equal(PairedEvaluation.summarize({ ...fixture, trials: trials.map(row => ({
      ...row, left: { ...row.left, timeline: { ...timeline, firstOutputMs } },
    })) }).ok, false);
  }
});
