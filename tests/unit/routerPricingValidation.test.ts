/** 路由定价归一与校验（2026-11-07 审计 P2）。 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ConfigBuilder } from '../../src/kernel/config/configBuilder.ts';

const builder = new ConfigBuilder();

test('路由定价：旧 per1k 形状可读（×1000 归一）', () => {
  const model = builder.buildRouter({
    strategy: 'least-cost',
    entries: [{ model: 'm', adapter: 'mock', pricing: { inputPer1k: 1, outputPer1k: 2 } }],
  });
  assert.equal(model.name, 'model-router');
});

test('路由定价：NaN/负数 fail-closed', () => {
  assert.throws(
    () =>
      builder.buildRouter({
        strategy: 'least-cost',
        entries: [
          { model: 'm', adapter: 'mock', pricing: { inputPer1M: Number.NaN, outputPer1M: 1 } },
        ],
      }),
    /定价非法/u,
  );
  assert.throws(
    () =>
      builder.buildRouter({
        strategy: 'least-cost',
        entries: [
          { model: 'm', adapter: 'mock', pricing: { inputPer1M: -1, outputPer1M: 1 } },
        ],
      }),
    /定价非法/u,
  );
});
