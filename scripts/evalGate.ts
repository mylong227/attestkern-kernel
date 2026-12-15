#!/usr/bin/env node
/**
 * 评测发布门禁（CR 2026-12 P0-B）：把基线与候选的 0/1 结果收敛成放行判定。
 *
 * 输入 JSON 形状：
 *   { "baseline": [0,1,...], "candidate": [0,1,...],
 *     "options": { "alpha": 0.05, "minimumN": 20, "k": 5, "tolerance": 0.02 } }
 *
 * 用法：
 *   node scripts/evalGate.ts <report.json>       # 打印判定；fail/inconclusive 退出码 1
 *   node scripts/evalGate.ts --selfcheck         # 内置用例自检（不读文件）
 */
import { readFileSync } from 'node:fs';
import { EvalReleaseGate } from '../src/kernel/eval/statistics/evalReleaseGate.ts';
import type { EvalGateOptions } from '../src/contracts/ports/eval/evalGateOptions.ts';

interface GateReport {
  readonly baseline: readonly number[];
  readonly candidate: readonly number[];
  readonly options?: EvalGateOptions | undefined;
}

/** 判定为可放行时退出 0；否则 1。 */
const verdictToExit = (verdict: string): number => (verdict === 'pass' ? 0 : 1);

/** 自检：显著改善放行、显著回退阻断、样本不足阻断。 */
const selfCheck = (): number => {
  const base = Array.from({ length: 30 }, () => 0);
  const better = Array.from({ length: 30 }, () => 1);
  const pass = EvalReleaseGate.evaluate(base, better);
  const fail = EvalReleaseGate.evaluate(better, base);
  const inconclusive = EvalReleaseGate.evaluate([1, 0], [0, 1]);
  const ok = verdictToExit(pass.verdict) === 0 && verdictToExit(fail.verdict) === 1 &&
    verdictToExit(inconclusive.verdict) === 1;
  console.log(JSON.stringify({
    selfcheck: ok,
    pass: pass.verdict,
    fail: fail.verdict,
    inconclusive: inconclusive.verdict,
  }));
  return ok ? 0 : 1;
};

const args = process.argv.slice(2);
if (args[0] === '--selfcheck') {
  process.exit(selfCheck());
}
if (args.length !== 1) {
  console.error('用法：node scripts/evalGate.ts <report.json> | --selfcheck');
  process.exit(1);
}
let report: GateReport;
try {
  report = JSON.parse(readFileSync(args[0] as string, 'utf8')) as GateReport;
} catch (error) {
  console.error(`读取报告失败：${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
const verdict = EvalReleaseGate.evaluate(report.baseline, report.candidate, report.options);
console.log(JSON.stringify(verdict));
process.exit(verdictToExit(verdict.verdict));
