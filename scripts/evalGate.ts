#!/usr/bin/env node
/**
 * 评测发布门禁（CR 2026-12 P0-B）：把基线与候选的 0/1 结果收敛成放行判定。
 *
 * 输入 JSON 形状（version 2）：
 *   { "version": 2,
 *     "tasks": [{ "baseline": [0,1,0,1,1], "candidate": [1,1,1,1,1] }, ...],
 *     "options": { "alpha": 0.05, "minimumN": 20, "k": 5, "tolerance": 0.02 },
 *     "provenance": { "baselineModel": "...", "candidateModel": "...", "harness": "...",
 *       "containerDigest": "<64hex>", "seed": 1, "publicDatasetDigest": "<64hex>",
 *       "heldOutDatasetDigest": "<64hex>", "budgetUsd": 10, "candidateCostUsd": 4,
 *       "maxP95WallMs": 5000, "p95WallMs": 2100 } }
 *
 * 用法：
 *   node scripts/evalGate.ts <report.json>       # 打印判定；fail/inconclusive 退出码 1
 *   node scripts/evalGate.ts --selfcheck         # 内置用例自检（不读文件）
 */
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EvalReleaseGate } from '../src/kernel/eval/statistics/evalReleaseGate.ts';
import type { EvalGateTask } from '../src/contracts/ports/eval/evalGateTask.ts';
import type { EvalGateReport } from '../src/contracts/ports/eval/evalGateReport.ts';

/** 判定为可放行时退出 0；否则 1。 */
const verdictToExit = (verdict: string): number => (verdict === 'pass' ? 0 : 1);

/** 自检：显著改善放行、显著回退阻断、样本不足阻断。 */
const selfCheck = (): number => {
  const repeated = (value: number): readonly number[] => Array.from({ length: 5 }, () => value);
  const tasksOf = (baseline: number, candidate: number): readonly EvalGateTask[] =>
    Array.from({ length: 30 }, () => ({
      baseline: repeated(baseline),
      candidate: repeated(candidate),
      ...(candidate === 0
        ? { failureClass: 'tool_selection' as const, recoveryLabel: 'safe-retry' as const }
        : {}),
    }));
  const reportOf = (baseline: number, candidate: number): EvalGateReport => ({
    version: 2,
    tasks: tasksOf(baseline, candidate),
    evidence: {
      trajectories: tasksOf(baseline, candidate).map((_, index) => ({
        taskId: `selfcheck-${String(index)}`,
        calls: [],
        rules: {},
      })),
    },
    provenance: {
      baselineModel: 'baseline-model',
      candidateModel: 'candidate-model',
      harness: 'selfcheck',
      containerDigest: 'a'.repeat(64),
      seed: 42,
      publicDatasetDigest: 'b'.repeat(64),
      heldOutDatasetDigest: 'c'.repeat(64),
      budgetUsd: 10,
      candidateCostUsd: 4,
      maxP95WallMs: 5_000,
      p95WallMs: 2_000,
    },
  });
  const pass = EvalReleaseGate.evaluateReport(reportOf(0, 1));
  const fail = EvalReleaseGate.evaluateReport(reportOf(1, 0));
  const inconclusive = EvalReleaseGate.evaluateReport({
    ...reportOf(0, 1),
    tasks: tasksOf(0, 1).slice(0, 2),
  });
  const noEvidence = EvalReleaseGate.evaluateReport({ ...reportOf(0, 1), evidence: undefined });
  const unclassified = EvalReleaseGate.evaluateReport({
    ...reportOf(1, 0),
    tasks: tasksOf(1, 0).map((task) => ({ baseline: task.baseline, candidate: task.candidate })),
  });
  const trajectoryViolation = EvalReleaseGate.evaluateReport({
    ...reportOf(0, 1),
    evidence: {
      trajectories: tasksOf(0, 1).map((_, index) => ({
        taskId: `selfcheck-${String(index)}`,
        calls: [{ callId: 'c1', name: 'tool', argsDigest: 'a'.repeat(64) }],
        rules: { maxSteps: 0 },
      })),
    },
  });
  const ok = verdictToExit(pass.verdict) === 0 && verdictToExit(fail.verdict) === 1 &&
    verdictToExit(inconclusive.verdict) === 1 && verdictToExit(noEvidence.verdict) === 1 &&
    verdictToExit(unclassified.verdict) === 1 && verdictToExit(trajectoryViolation.verdict) === 1;
  console.log(JSON.stringify({
    selfcheck: ok,
    pass: pass.verdict,
    fail: fail.verdict,
    inconclusive: inconclusive.verdict,
    noEvidence: noEvidence.reasons[0],
    unclassified: unclassified.reasons[0],
    trajectoryViolation: trajectoryViolation.reasons[0],
  }));
  return ok ? 0 : 1;
};

/**
 * 真实报告路径自检：把 pass 与 regression 两份报告落盘再读回，走与生产完全相同的
 * `readFileSync → evaluateReport → verdictToExit` 路径，验证 CI 注入回归时门禁变红。
 * 与 --selfcheck 的区别：selfcheck 直接调内存对象，fixture 覆盖真实文件 I/O 与退出码。
 */
const fixtureCheck = (): number => {
  const repeated = (value: number): readonly number[] => Array.from({ length: 5 }, () => value);
  const tasksOf = (baseline: number, candidate: number): readonly EvalGateTask[] =>
    Array.from({ length: 30 }, (_, index) => ({
      baseline: repeated(baseline),
      candidate: repeated(candidate),
      failureClass: candidate === 0 ? 'timeout' as const : undefined,
      recoveryLabel: candidate === 0 ? 'safe-retry' as const : undefined,
      ...(index < 0 ? { stratum: 'unreachable' } : {}),
    }));
  const reportOf = (baseline: number, candidate: number): EvalGateReport => ({
    version: 2,
    tasks: tasksOf(baseline, candidate),
    evidence: {
      trajectories: tasksOf(baseline, candidate).map((_, index) => ({
        taskId: `fixture-${String(index)}`, calls: [], rules: {},
      })),
    },
    provenance: {
      baselineModel: 'baseline-model', candidateModel: 'candidate-model', harness: 'fixture',
      containerDigest: 'a'.repeat(64), seed: 42,
      publicDatasetDigest: 'b'.repeat(64), heldOutDatasetDigest: 'c'.repeat(64),
      budgetUsd: 10, candidateCostUsd: 4, maxP95WallMs: 5_000, p95WallMs: 2_000,
    },
  });
  const tmp = join(tmpdir(), `attestkern-evalgate-${String(process.pid)}.json`);
  try {
    const evaluate = (report: EvalGateReport): number => {
      writeFileSync(tmp, JSON.stringify(report), 'utf8');
      const verdict = EvalReleaseGate.evaluateReport(JSON.parse(readFileSync(tmp, 'utf8')) as unknown);
      return verdictToExit(verdict.verdict);
    };
    const passExit = evaluate(reportOf(0, 1));
    const regressionExit = evaluate(reportOf(1, 0));
    const ok = passExit === 0 && regressionExit === 1;
    console.log(JSON.stringify({ fixture: ok, passExit, regressionExit }));
    return ok ? 0 : 1;
  } finally {
    rmSync(tmp, { force: true });
  }
};

const args = process.argv.slice(2);
if (args[0] === '--selfcheck') {
  process.exit(selfCheck());
}
if (args[0] === '--fixture') {
  process.exit(fixtureCheck());
}
if (args.length !== 1) {
  console.error('用法：node scripts/evalGate.ts <report.json> | --selfcheck');
  process.exit(1);
}
let report: unknown;
try {
  report = JSON.parse(readFileSync(args[0] as string, 'utf8'));
} catch (error) {
  console.error(`读取报告失败：${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
const verdict = EvalReleaseGate.evaluateReport(report);
console.log(JSON.stringify(verdict));
process.exit(verdictToExit(verdict.verdict));
