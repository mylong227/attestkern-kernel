#!/usr/bin/env node
/**
 * 多模型 k≥5 评测预算准入 CLI（B+ 方案 P2）：发布前评测的最小预算与凭据闸门。
 *
 * 内核不运行模型、不伪造评测结果——只按不可信请求判定「能否进入发布前多模型评测」：
 * 模型数≥2、k≥5、凭据获批、预算获批、花费不超预算、held-out 与公开集 digest 分离且合法、
 * 容器摘要合法。任一不满足即降为 smoke，`releaseEligible=false`。
 *
 * 输入 JSON 形状（EvalBudgetRequest）：
 *   { "profile": "release", "modelIds": ["a","b"], "k": 5,
 *     "credentialsApproved": true, "budgetApproved": true, "costUsd": 4, "budgetUsd": 10,
 *     "publicDatasetDigest": "<64hex>", "heldOutDatasetDigest": "<64hex>",
 *     "containerDigest": "<64hex>" }
 *
 * 用法：
 *   node scripts/evalBudget.ts <request.json>    # 非 release 准入退出码 1
 *   node scripts/evalBudget.ts --selfcheck       # 内置用例自检（不读文件）
 */
import { readFileSync } from 'node:fs';
import { EvalBudgetProfilePolicy } from '../src/kernel/eval/statistics/evalBudgetProfilePolicy.ts';
import type { EvalBudgetRequest } from '../src/contracts/ports/eval/evalBudgetRequest.ts';

/** 准入放行时退出 0，否则 1。 */
const verdictToExit = (releaseEligible: boolean): number => (releaseEligible ? 0 : 1);

/** 自检：全条件放行、逐条缺口阻断、脏输入 fail-closed。 */
const selfCheck = (): number => {
  const HASH = 'a'.repeat(64);
  const base: EvalBudgetRequest = {
    profile: 'release',
    modelIds: ['model-a', 'model-b'],
    k: 5,
    credentialsApproved: true,
    budgetApproved: true,
    costUsd: 4,
    budgetUsd: 10,
    publicDatasetDigest: HASH,
    heldOutDatasetDigest: 'b'.repeat(64),
    containerDigest: 'c'.repeat(64),
  };
  const eligible = EvalBudgetProfilePolicy.evaluate(base).releaseEligible;
  const single = EvalBudgetProfilePolicy.evaluate({ ...base, modelIds: ['only'] }).releaseEligible;
  const lowK = EvalBudgetProfilePolicy.evaluate({ ...base, k: 3 }).releaseEligible;
  const noCred = EvalBudgetProfilePolicy.evaluate({ ...base, credentialsApproved: false }).releaseEligible;
  const overBudget = EvalBudgetProfilePolicy.evaluate({ ...base, costUsd: 99 }).releaseEligible;
  const reused = EvalBudgetProfilePolicy.evaluate({ ...base, heldOutDatasetDigest: HASH }).releaseEligible;
  const dirty = EvalBudgetProfilePolicy.evaluate(null).releaseEligible;
  const missing = EvalBudgetProfilePolicy.evaluate({ ...base, publicDatasetDigest: undefined }).releaseEligible;
  const duplicate = EvalBudgetProfilePolicy.evaluate({ ...base, modelIds: ['a', ' a '] }).releaseEligible;
  const ok = eligible && !missing && !duplicate && !single && !lowK && !noCred && !overBudget && !reused && !dirty;
  console.log(JSON.stringify({
    selfcheck: ok,
    eligible, missing, duplicate, single, lowK, noCred, overBudget, reused, dirty,
  }));
  return ok ? 0 : 1;
};

const args = process.argv.slice(2);
if (args[0] === '--selfcheck') {
  process.exit(selfCheck());
}
if (args.length !== 1) {
  console.error('用法：node scripts/evalBudget.ts <request.json> | --selfcheck');
  process.exit(1);
}
let request: unknown;
try {
  request = JSON.parse(readFileSync(args[0] as string, 'utf8'));
} catch (error) {
  console.error(`读取请求失败：${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
const verdict = EvalBudgetProfilePolicy.evaluate(request);
console.log(JSON.stringify(verdict));
process.exit(verdictToExit(verdict.releaseEligible));
