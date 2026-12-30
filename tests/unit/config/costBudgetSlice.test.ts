import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { AttestConfig } from '../../../src/contracts/ports/config/attestConfig.ts';
import { DEFAULT_SOFT_RATIO } from '../../../src/kernel/adapters/model/costBudget.ts';
import { ConfigFileCodec } from '../../../src/kernel/config/configFileCodec.ts';
import { ConfigComposer } from '../../../src/kernel/composition/configComposer.ts';
import { MANIFEST_SLICES } from '../../../src/kernel/composition/moduleManifest.ts';
import { CostBudgetProjection } from '../../../src/kernel/config/slices/costBudgetProjection.ts';
import { costBudgetSchema } from '../../../src/kernel/config/slices/costBudgetSlice.ts';

/** 阶段 1 第二条垂直链：成本预算默认值/区间单源，装配器不再 `?? DEFAULT_SOFT_RATIO`。 */

test('缺省与旧行为等价：软阈值 0.8 / 硬熔断 / 无预算', () => {
  const budget = CostBudgetProjection.of({} as AttestConfig);
  assert.equal(budget.costBudgetUsd, undefined);
  assert.equal(budget.turnCostEnvelopeUsd, undefined);
  assert.equal(budget.costBudgetSoftRatio, DEFAULT_SOFT_RATIO);
  assert.equal(budget.costBudgetOnExceed, 'fail');
});

test('显式覆盖被保留（含 warn 软预算档）', () => {
  const budget = CostBudgetProjection.of({
    costBudgetUsd: 12.5,
    turnCostEnvelopeUsd: 3,
    costBudgetSoftRatio: 0.5,
    costBudgetOnExceed: 'warn',
  } as AttestConfig);
  assert.equal(budget.costBudgetUsd, 12.5);
  assert.equal(budget.turnCostEnvelopeUsd, 3);
  assert.equal(budget.costBudgetSoftRatio, 0.5);
  assert.equal(budget.costBudgetOnExceed, 'warn');
});

test('编程注入的非正预算按「未启用」处理（兼容旧语义）', () => {
  assert.equal(CostBudgetProjection.of({ costBudgetUsd: 0 } as AttestConfig).costBudgetUsd, undefined);
  assert.equal(CostBudgetProjection.of({ costBudgetUsd: -1 } as AttestConfig).costBudgetUsd, undefined);
});

test('软阈值越界 fail-closed（>1 不再静默压回 0.8）', () => {
  assert.throws(() => costBudgetSchema.parse({ costBudgetSoftRatio: 1.5 }));
  assert.throws(() => costBudgetSchema.parse({ costBudgetSoftRatio: 0 }));
  assert.throws(() => costBudgetSchema.parse({ costBudgetUsd: 0 }));
});

test('未知键与非法枚举 fail-closed', () => {
  assert.throws(() => costBudgetSchema.parse({ costBudgetTypo: 1 }));
  assert.throws(() => costBudgetSchema.parse({ costBudgetOnExceed: 'ignore' }));
});

test('未决费用凭据容量只接受有界正整数，支持配置文件和编程覆盖', () => {
  for (const value of [0, -1, 0.5, NaN, Infinity, 65_537, '2', null]) {
    assert.throws(() => costBudgetSchema.parse({ costBudgetOnExceed: { mode: 'fail', pendingLimit: value } }));
  }
  assert.throws(() => costBudgetSchema.parse({ costBudgetOnExceed: { mode: 'warn', pendingLimit: 1 } }));
  assert.throws(() => costBudgetSchema.parse({ costBudgetOnExceed: { mode: 'fail', pendingLimit: 1, extra: 1 } }));
  for (const pendingLimit of [1, 65_536]) {
    const config = { costBudgetOnExceed: { mode: 'fail' as const, pendingLimit } };
    assert.deepEqual(CostBudgetProjection.of(config as AttestConfig).costBudgetOnExceed, config.costBudgetOnExceed);
    assert.deepEqual(ConfigFileCodec.nest(config), { cost: config });
  }
});

test('切片已登记进清单，Composer 产出冻结快照', () => {
  const snapshot = new ConfigComposer(MANIFEST_SLICES).compose({
    modelAccess: {},
    costBudget: { costBudgetUsd: 10 },
  });
  assert.ok(Object.isFrozen(snapshot));
  const budget = snapshot['costBudget'] as { readonly costBudgetUsd?: number };
  assert.equal(budget.costBudgetUsd, 10);
  assert.ok(Object.isFrozen(snapshot['costBudget']));
});
