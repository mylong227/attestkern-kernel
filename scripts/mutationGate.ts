#!/usr/bin/env node
/**
 * 变异锚点门禁 CLI（CR 2026-12 P0-C）。
 *
 * 能力边界（如实）：不 spawn 测试、不生成变异体跑分；只机检四个不变量的
 * fail-closed 判定标记仍在、守卫测试仍在且有足够用例。任一锚点失效即退出码 1。
 * 用法：node scripts/mutationGate.ts [仓库根]
 */
import { MutationGate } from '../src/kernel/eval/statistics/mutationGate.ts';

const root = process.argv[2] ?? process.cwd();
const report = MutationGate.check(root);
for (const site of report.sites) {
  const status = site.ok ? 'OK' : 'FAIL';
  console.log(
    `[mutation:${status}] ${site.invariant} token=${String(site.tokenFound)} ` +
      `guard=${String(site.testExists)} cases=${String(site.caseCount)}`,
  );
}
console.log(`[mutation:gate] ${report.ok ? 'OK' : 'FAIL'} —— ${String(report.sites.length)} 个不变量锚点`);
process.exit(report.ok ? 0 : 1);
