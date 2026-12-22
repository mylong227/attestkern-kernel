import assert from 'node:assert/strict';
import { test } from 'vitest';
import { ConfigFileCodec } from '../../../src/kernel/config/configFileCodec.ts';
import { ConfigValidation } from '../../../src/kernel/config/configError/configValidation.ts';
import { AttestError, ErrorCode } from '../../../src/contracts/errors/attestError.ts';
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

const examples = {
  modelAdapter: 'mock', baseUrl: 'https://example.invalid', apiKey: 'test-only',
  storageAdapter: 'memory', storageDir: 'tmp', elevatedSandbox: 'restricted', maxSteps: 0,
  modelCircuitBreaker: false, modelCircuitBreakerThreshold: 1, modelCircuitBreakerOpenMs: 1000,
  costBudgetUsd: 1, costBudgetOnExceed: 'warn', costBudgetSoftRatio: 1,
};
const configError = (error: unknown) => error instanceof AttestError && error.code === ErrorCode.CONFIG_ERROR;

test('各别名仅在兼容入口转换，错误值拒绝，文件往返只写规范键', () => {
  for (const [alias, key] of Object.entries(ConfigKeyAliases.MAP)) {
    assert.ok(Object.hasOwn(examples, key), alias);
    const value = examples[key as keyof typeof examples];
    const normalized = ConfigValidation.normalizeConfig({ [alias]: value });
    assert.deepEqual(normalized, { [key]: value });
    assert.deepEqual(ConfigFileCodec.flatten(ConfigFileCodec.nest(normalized), 'fixture'), normalized);
    assert.throws(() => ConfigValidation.normalizeConfig({ [alias]: {} }), configError, alias);
    assert.throws(() => ConfigFileCodec.flatten({ [alias]: value }, 'fixture'), configError, alias);
  }
});

test('同层的旧键与规范键不能用书写顺序互相覆盖', () => {
  for (const input of [{ maxSteps: 1, max_steps: 0 }, { max_steps: 0, maxSteps: 1 }, { cost_budget: 1, 'cost-budget': 2 }]) {
    assert.throws(() => ConfigValidation.normalizeConfig(input), configError);
  }
});
