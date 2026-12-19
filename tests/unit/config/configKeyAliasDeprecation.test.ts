import assert from 'node:assert/strict';
import { test } from 'vitest';
import { ConfigKeyAliases } from '../../../src/kernel/config/configKeyAliases.ts';

/**
 * 阶段 1 步骤 6：ConfigKeyAliases 降级为一次性 legacy codec——
 * 仍需把旧键映射到规范键（行为等价），但持有明确的退役版本/日期，避免无限期别名。
 */

test('别名仍映射到规范键（过渡期行为不变）', () => {
  assert.equal(ConfigKeyAliases.canonical('base_url'), 'baseUrl');
  assert.equal(ConfigKeyAliases.canonical('model-circuit-breaker-threshold'), 'modelCircuitBreakerThreshold');
  assert.equal(ConfigKeyAliases.canonical('cost_budget'), 'costBudgetUsd');
  // 非别名键原样返回。
  assert.equal(ConfigKeyAliases.canonical('baseUrl'), 'baseUrl');
});

test('别名声明了明确的退役版本与删除日期', () => {
  assert.match(ConfigKeyAliases.REMOVAL_VERSION, /^\d+\.\d+\.\d+$/u);
  assert.match(ConfigKeyAliases.REMOVAL_DATE, /^\d{4}-\d{2}-\d{2}$/u);
});

test('原型污染键不被当作别名（hasOwn 语义保持）', () => {
  assert.equal(ConfigKeyAliases.canonical('__proto__'), '__proto__');
  assert.equal(ConfigKeyAliases.canonical('constructor'), 'constructor');
});
