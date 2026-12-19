/**
 * 阶段 1 步骤 4：组合根快照装配判据——ConfigComposer 在启动期成为已迁字段的唯一解析 owner，
 * 冻结快照写回散点字段后，装配器经 legacy projection 读到同一结果；非法值 fail-closed。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ConfigSnapshotComposer } from '../../../src/kernel/composition/configSnapshotComposer.ts';
import { CostBudgetProjection } from '../../../src/kernel/config/slices/costBudgetProjection.ts';
import { ModelAccessProjection } from '../../../src/kernel/config/slices/modelAccessProjection.ts';
import type { AttestConfig } from '../../../src/contracts/ports/config/attestConfig.ts';

test('快照装配：缺省配置下写回不改变任何散点字段（未配置=走默认，默认值仍唯一在 schema）', () => {
  const input = { workspaceRoot: '/tmp' };
  const applied = ConfigSnapshotComposer.apply(input as AttestConfig);
  assert.deepEqual(applied, input);
  assert.equal(applied.modelRetry, undefined);
  assert.equal(applied.costBudgetUsd, undefined);
});

test('快照装配：显式值写回的是 composer 已解析值，与装配器 projection 读到的结果一致', () => {
  const input = {
    workspaceRoot: '/tmp',
    modelRetry: false,
    modelRetryMaxAttempts: 5,
    modelCircuitBreakerThreshold: 7,
    costBudgetUsd: 2,
    costBudgetSoftRatio: 0.5,
    costBudgetOnExceed: 'warn',
  };
  const asConfig = input as AttestConfig;
  const applied = ConfigSnapshotComposer.apply(asConfig);
  // 写回值 = 各切片解析值（同一 schema 幂等重解析）
  assert.equal(applied.modelRetry, ModelAccessProjection.of(asConfig).retryEnabled);
  assert.equal(applied.modelRetryMaxAttempts, ModelAccessProjection.of(asConfig).maxAttempts);
  assert.equal(applied.modelCircuitBreakerThreshold, ModelAccessProjection.of(asConfig).failureThreshold);
  assert.equal(applied.costBudgetUsd, CostBudgetProjection.of(asConfig).costBudgetUsd);
  assert.equal(applied.costBudgetSoftRatio, CostBudgetProjection.of(asConfig).costBudgetSoftRatio);
  assert.equal(applied.costBudgetOnExceed, CostBudgetProjection.of(asConfig).costBudgetOnExceed);
  // 未显式配置的字段不被凭空写入
  assert.equal(applied.modelRetryBaseDelayMs, undefined);
  assert.equal(applied.turnCostEnvelopeUsd, undefined);
});

test('快照装配：costBudgetUsd<=0 的历史语义保留（投影为 undefined，写回覆盖原值）', () => {
  const input = { workspaceRoot: '/tmp', costBudgetUsd: -1 };
  const applied = ConfigSnapshotComposer.apply(input as AttestConfig);
  assert.equal(applied.costBudgetUsd, undefined);
  assert.equal(CostBudgetProjection.of(applied).costBudgetUsd, undefined);
});

test('快照装配：非法切片值在启动期 fail-closed（先于任何端口装配）', () => {
  assert.throws(
    () => ConfigSnapshotComposer.apply({ workspaceRoot: '/tmp', costBudgetSoftRatio: 5 } as AttestConfig),
    (error: unknown) => error instanceof Error && /costBudget|softRatio|切片/.test(error.message),
  );
  assert.throws(
    () => ConfigSnapshotComposer.apply({ workspaceRoot: '/tmp', modelRetryMaxAttempts: 0 } as AttestConfig),
    (error: unknown) => error instanceof Error && /modelAccess|maxAttempts|切片/.test(error.message),
  );
});

test('快照装配：写回后重复应用幂等（同输入同字节）', () => {
  const input = {
    workspaceRoot: '/tmp',
    modelRetryMaxAttempts: 4,
    costBudgetUsd: 3,
  };
  const once = ConfigSnapshotComposer.apply(input as AttestConfig);
  const twice = ConfigSnapshotComposer.apply(once);
  assert.deepEqual(twice, once);
});
