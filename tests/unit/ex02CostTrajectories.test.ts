/**
 * EX-02 可预测的路由、费用与取消：两条验收数值示例与四种费用轨迹的回归。
 *
 * 数值口径：`outputPer1M = 10_000` ⇒ 每 10 个输出 token 恰好 0.10 USD，
 * 输入价 0 ⇒ 预占金额 = `maxOutputTokens / 100`（USD）。
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test, vi } from 'vitest';

import type { ModelOutput, ModelRequest, ModelUsage } from '../../src/contracts/ports/model/model.ts';
import { BudgetExceededError } from '../../src/contracts/ports/model/model.ts';
import { ModelCallError } from '../../src/contracts/errors/modelCallError.ts';
import { AttestKernel } from '../../src/index.ts';
import { BudgetedModel } from '../../src/kernel/adapters/model/budgetedModel.ts';
import { CostBudget } from '../../src/kernel/adapters/model/costBudget.ts';
import { ModelRouter } from '../../src/kernel/adapters/model/modelRouter.ts';

const usage = (completionTokens: number): ModelUsage =>
  ({ promptTokens: 0, completionTokens, totalTokens: completionTokens });
const priced = { inputPer1M: 0, outputPer1M: 10_000 };
const input: ModelRequest = { messages: [{ role: 'user', content: 'hello' }], tools: [], maxOutputTokens: 80 };

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'attestkern-ex02-'));
  vi.stubEnv('ATTESTKERN_HOME', join(root, 'home'));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

test('EX-02 验收①：预算 1.00 已核 0.30，备选预占 0.80 不得发起', async () => {
  const budget = new CostBudget(1, new Map([['A', priced], ['B', priced]]));
  let backupCalls = 0;
  const router = new ModelRouter({ strategy: 'health-fallback', entries: [
    { model: 'A', adapter: new BudgetedModel({ name: 'A', generate: async () => {
      throw new ModelCallError('down', { retryable: true, usage: usage(30) });
    } }, budget) },
    { model: 'B', adapter: new BudgetedModel({ name: 'B', generate: async () => {
      backupCalls += 1;
      return { usage: usage(10) };
    } }, budget) },
  ] });
  await assert.rejects(router.generate(input), BudgetExceededError);
  assert.equal(backupCalls, 0, '备选预占超出剩余额度，请求未发出');
  assert.equal(budget.spentUsd, 0.3);
  const snapshot = budget.snapshot();
  assert.equal(snapshot.remainingUsd, 0.7);
  assert.equal(snapshot.pendingUsage, undefined, '已核用量当场结算，不欠凭据');
  const attempts = snapshot.attempts!;
  const settled = attempts.find(attempt => attempt.model === 'A')!;
  assert.equal(settled.outcome, 'completed');
  assert.equal(settled.usageClass, 'reported');
  assert.equal(settled.costUsd, 0.3);
  const blocked = attempts.find(attempt => attempt.model === 'B')!;
  assert.equal(blocked.outcome, 'not-dispatched');
  assert.equal(blocked.usageClass, 'unknown');
  assert.equal(blocked.costUsd, 0);
  assert.equal(blocked.priceVersion, budget.priceVersion);
  assert.ok(settled.attemptId !== blocked.attemptId, '每次尝试各有标识');
  assert.deepEqual(snapshot.usageByModel, [
    { model: 'A', promptTokens: 0, completionTokens: 30, cachedPromptTokens: 0, cacheWritePromptTokens: 0, verifiedCostUsd: 0.3, estimatedCostUsd: 0 },
  ], '未派发的模型不产生任何汇总');
});

test('EX-02 验收②：备选只需 0.50 实耗 0.40，总额 0.70', async () => {
  const budget = new CostBudget(1, new Map([['A', priced], ['B', priced]]));
  const router = new ModelRouter({ strategy: 'health-fallback', entries: [
    { model: 'A', adapter: new BudgetedModel({ name: 'A', generate: async () => {
      throw new ModelCallError('down', { retryable: true, usage: usage(30) });
    } }, budget) },
    { model: 'B', adapter: new BudgetedModel({ name: 'B', generate: async () => ({ usage: usage(40) }) }, budget) },
  ] });
  const small: ModelRequest = { ...input, maxOutputTokens: 50 };
  const output = await router.generate(small);
  assert.equal(output.attempts, 2);
  assert.equal(budget.spentUsd, 0.7, '预占 0.50 只按实际 0.40 结算');
  assert.ok(Math.abs(budget.snapshot().remainingUsd - 0.3) < 1e-9);
  assert.equal(budget.snapshot().pendingUsage, undefined, '预留额已释放');
  const byModel = Object.fromEntries(
    budget.snapshot().usageByModel!.map(summary => [summary.model, summary]),
  );
  assert.equal(byModel['A']!.verifiedCostUsd, 0.3);
  assert.equal(byModel['B']!.verifiedCostUsd, 0.4);
  assert.equal(byModel['B']!.estimatedCostUsd, 0);
  const attempts = budget.snapshot().attempts!;
  assert.deepEqual(attempts.map(attempt => `${attempt.model}:${attempt.outcome}`),
    ['A:completed', 'B:completed']);
  assert.ok(attempts.every(attempt => attempt.priceVersion === budget.priceVersion));
});

test('EX-02：四种费用轨迹同账本可查，核对后待核轨迹转为已完成', async () => {
  const budget = new CostBudget(1, new Map([['A', priced]]));
  let calls = 0;
  const adapter = new BudgetedModel({ name: 'A', generate: async (): Promise<ModelOutput> => {
    calls += 1;
    if (calls === 2) throw new ModelCallError('network dropped', { retryable: true });
    if (calls === 3) return { text: 'no-usage' };
    return { usage: usage(30) };
  } }, budget, 20);
  const small: ModelRequest = { ...input, maxOutputTokens: 20 };
  await adapter.generate(small);                                   // ① 单次成功（已核 0.30）
  await assert.rejects(adapter.generate(small), /network dropped/u); // ② 已发未收齐（无读数）
  await adapter.generate(small);                                   // ③ 已完成但费用待核（本地估算）
  const reconcilable = budget.snapshot().attempts!
    .findLast(attempt => attempt.outcome === 'pending-reconcile')!;
  assert.equal(budget.reconcileUsage(reconcilable.attemptId, usage(40)), true);
  assert.equal(budget.reconcileUsage(reconcilable.attemptId, usage(40)), false, '一次尝试只结算一次');
  budget.record('A', usage(30));                                   // 补记到 1.00 触发熔断
  await assert.rejects(adapter.generate(small), BudgetExceededError); // ④ 未派发拒绝
  assert.equal(budget.spentUsd, 1);
  const attempts = budget.snapshot().attempts!;
  // ③ 的待核轨迹在核对后就地转为 completed（真实用量 0.40 取代估算）。
  assert.deepEqual(attempts.map(attempt => attempt.outcome), [
    'completed', 'dispatched-incomplete', 'completed', 'completed', 'not-dispatched',
  ]);
  assert.deepEqual(attempts.map(attempt => attempt.usageClass),
    ['reported', 'unknown', 'reported', 'reported', 'unknown']);
  assert.equal(new Set(attempts.map(attempt => attempt.attemptId)).size, attempts.length, '尝试标识唯一');
  const summary = budget.snapshot().usageByModel![0]!;
  assert.equal(summary.model, 'A');
  assert.equal(summary.completionTokens, 100);
  assert.equal(summary.verifiedCostUsd, 1, '核对后估算转入已核');
  assert.equal(summary.estimatedCostUsd, 0);
});

test('EX-02：并发两请求不得同时花掉同一余额', async () => {
  const budget = new CostBudget(1, new Map([['A', priced]]));
  const release = Promise.withResolvers<void>();
  let started = 0;
  const first = budget.runMetered('A', 0, 60, async () => {
    started += 1;
    await release.promise;
    budget.record('A', usage(50));
    return 'first';
  });
  await assert.rejects(budget.runMetered('A', 0, 60, async () => {
    started += 1;
    return 'second';
  }), BudgetExceededError);
  assert.equal(started, 1, '预占中的余额不能被第二个请求再次使用');
  release.resolve();
  assert.equal(await first, 'first');
  assert.equal(budget.spentUsd, 0.5);
  assert.equal(budget.snapshot().remainingUsd, 0.5);
  assert.deepEqual(budget.snapshot().usageByModel!.map(summary => summary.model), ['A']);
});

test('EX-02：费用轨迹有界（256 条），滚出台账的凭据仍可核对', async () => {
  const budget = new CostBudget(1000, new Map([['A', priced]]));
  budget.observe('A', undefined, 10); // 已发未收齐：凭据 + 轨迹
  const claim = budget.snapshot().pendingUsage![0]!;
  for (let i = 0; i < 260; i++) budget.record('A', usage(1));
  const attempts = budget.snapshot().attempts!;
  assert.equal(attempts.length, 256, '台账有界，超出丢弃最旧');
  assert.ok(!attempts.some(attempt => attempt.attemptId === claim.attemptId), '旧轨迹已滚出');
  assert.equal(budget.reconcileUsage(claim.attemptId, usage(2)), true, '凭据核对不依赖轨迹留存');
  assert.ok(Math.abs(budget.spentUsd - 2.62) < 1e-9);
});

test('EX-02：软预算照常记账并记录轨迹，不阻断派发', async () => {
  const soft = new CostBudget(1, new Map([['A', priced]]), undefined, undefined, false);
  await new BudgetedModel({ name: 'A', generate: async () => ({ usage: usage(30) }) }, soft).generate(input);
  assert.equal(soft.spentUsd, 0.3);
  const [summary] = soft.snapshot().usageByModel!;
  assert.equal(summary!.verifiedCostUsd, 0.3);
  assert.deepEqual(soft.snapshot().attempts!.map(attempt => attempt.outcome), ['completed']);
});

test('EX-02：畸形用量以 usageClass unknown 如实自报，不冒充已核', () => {
  const budget = new CostBudget(100, new Map([['A', priced]]));
  budget.record('A', { promptTokens: Number.NaN, completionTokens: 5, totalTokens: 5 });
  assert.equal(budget.snapshot().attempts![0]!.usageClass, 'unknown');
  assert.deepEqual(budget.snapshot().unmeasuredModels, ['A']);
  const [summary] = budget.snapshot().usageByModel!;
  assert.equal(summary!.verifiedCostUsd, 0);
  assert.ok(Math.abs(summary!.estimatedCostUsd - 0.05) < 1e-9);
});

test('EX-02：价表版本随内容变化，任务结果携带按模型汇总', async () => {
  const same = [new CostBudget(1, new Map([['A', priced]])), new CostBudget(1, new Map([['A', priced]]))];
  assert.equal(same[0]!.priceVersion, same[1]!.priceVersion, '同价目表同版本');
  const other = new CostBudget(1, new Map([['A', { ...priced, outputPer1M: 20_000 }]]));
  assert.notEqual(same[0]!.priceVersion, other.priceVersion, '改单价即换版本');
  assert.equal(same[0]!.snapshot().priceVersion, same[0]!.priceVersion);

  const kernel = await AttestKernel.create({
    workspaceRoot: root, storage: 'memory',
    integrations: { model: { name: 'gemini-2.5-pro', generate: async () => ({ text: 'ok', usage: usage(30) }) } },
    policy: { costBudgetUsd: 1 },
  });
  try {
    const result = await kernel.runTask('总结一句');
    assert.equal(result.status, 'completed');
    assert.match(result.usage.priceVersion!, /^[0-9a-f]{12}$/u, '价目表版本随结果可见');
    const summary = result.usage.byModel!.find(entry => entry.model === 'gemini-2.5-pro');
    assert.ok(summary, '任务结果按模型汇总用量');
    assert.ok(summary!.verifiedCostUsd > 0, '端点回传用量按价目表折算为已核费用');
    assert.equal(summary!.estimatedCostUsd, 0);
    assert.ok(result.usage.attempts!.some(attempt => attempt.model === 'gemini-2.5-pro' && attempt.outcome === 'completed'));
    const again = await kernel.runTask('再来一句');
    assert.equal(again.usage.priceVersion, result.usage.priceVersion, '同一配置版本稳定');
  } finally {
    await kernel.close();
  }
});
