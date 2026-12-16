#!/usr/bin/env node
/**
 * 官方 conformance 结果门禁（P1-D 接入骨架，不伪造结论）。
 *
 * 用法：
 *   node scripts/conformanceGate.ts --selfcheck
 *     # 内置合成 checks + 基线自检投影与守卫判据，零外部依赖。
 *   node scripts/conformanceGate.ts <checks.json> <baseline.json>
 *     # checks.json：官方 conformance 写出的检查数组（如 results/<...>/checks.json）；
 *     # baseline.json：expected-failures 基线（版本 + 要求集哈希 + 预期失败 id）。
 *
 * 退出码：0 = 基线与观察一致；1 = 判据失败；2 = 输入不可读/形状非法。
 *
 * 诚实边界：本脚本消费**真实 TCK 产物**；未接官方结果时只有 --selfcheck 的合成用例，
 * 合成用例通过不代表 conformance 通过。要求集版本/哈希由基线声明，脚本不臆造。
 */
import { readFileSync } from 'node:fs';

import { ConformanceBaselineGuard } from '../src/kernel/eval/conformanceBaselineGuard.ts';
import { ConformanceProjection } from '../src/kernel/eval/conformanceProjection.ts';
import type { ConformanceBaseline } from '../src/contracts/ports/eval/conformanceBaseline.ts';
import type { ConformanceCheck } from '../src/contracts/ports/eval/conformanceCheck.ts';

const REQ_SET = '2026-07-28';
const REQ_HASH = 'a'.repeat(64);

/** 打印判定并返回退出码。 */
const conclude = (report: ReturnType<typeof ConformanceBaselineGuard.compare>): number => {
  console.log(
    `[conformance] ${report.ok ? 'OK' : 'FAIL'} checks=${String(report.checks)} ` +
      `expectedFailuresConfirmed=${String(report.expectedFailuresConfirmed)}`,
  );
  for (const problem of report.problems) {
    console.error(`[conformance] ${problem.code} ${problem.check}: ${problem.detail}`);
  }
  return report.ok ? 0 : 1;
};

const argv = process.argv.slice(2);
if (argv[0] === '--selfcheck') {
  // 合成：一个预期失败项确实失败、一个基线外项通过 → 判据应放行。
  const baseline: ConformanceBaseline = {
    requirementSet: REQ_SET,
    requirementsHash: REQ_HASH,
    expectedFailures: ['resources-subscribe'],
    note: 'selfcheck 合成基线（非真实 conformance 结论）',
  };
  const checks: ConformanceCheck[] = [
    { id: 'server-info', status: 'SUCCESS' },
    { id: 'resources-subscribe', status: 'FAILURE' },
    { id: 'informational', status: 'INFO' },
  ];
  const observation = ConformanceProjection.project(checks, REQ_SET, REQ_HASH);
  process.exit(conclude(ConformanceBaselineGuard.compare(baseline, observation)));
}

const [checksPath, baselinePath] = argv as [string | undefined, string | undefined];
if (checksPath === undefined || baselinePath === undefined) {
  console.error('用法：node scripts/conformanceGate.ts --selfcheck | <checks.json> <baseline.json>');
  process.exit(2);
}
try {
  const checks = JSON.parse(readFileSync(checksPath, 'utf8')) as ConformanceCheck[];
  const baseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as ConformanceBaseline;
  if (
    baseline === null ||
    typeof baseline.requirementSet !== 'string' ||
    typeof baseline.requirementsHash !== 'string' ||
    !Array.isArray(baseline.expectedFailures)
  ) {
    throw new TypeError('baseline.json 形状非法');
  }
  const observation = ConformanceProjection.project(
    checks, baseline.requirementSet, baseline.requirementsHash,
  );
  process.exit(conclude(ConformanceBaselineGuard.compare(baseline, observation)));
} catch (err) {
  console.error(`[conformance] FAIL 输入不可读/形状非法：${err instanceof Error ? err.message : String(err)}`);
  process.exit(2);
}
