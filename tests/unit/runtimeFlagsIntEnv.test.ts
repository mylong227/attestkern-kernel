/**
 * `RuntimeFlags.intEnv` 校验分支（原 `LimitEnv` 已归并于此）：
 * 未配置 / 空 / 非整数 / 低于下限 → 安全回退 fallback；合法整数 → 生效。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { RuntimeFlags } from '../../src/kernel/core/runtimeFlags.ts';

const KEY = 'ATTESTKERN_TEST_LIMIT_UNIT';
const envOf = (value: string | undefined): NodeJS.ProcessEnv =>
  value === undefined ? {} : { [KEY]: value };

test('RuntimeFlags.intEnv：未配置时回退 fallback', () => {
  assert.strictEqual(RuntimeFlags.intEnv(KEY, 42, 1, envOf(undefined)), 42);
});

test('RuntimeFlags.intEnv：空字符串回退 fallback', () => {
  assert.strictEqual(RuntimeFlags.intEnv(KEY, 7, 1, envOf('   ')), 7);
});

test('RuntimeFlags.intEnv：非数字回退 fallback', () => {
  assert.strictEqual(RuntimeFlags.intEnv(KEY, 7, 1, envOf('abc')), 7);
});

test('RuntimeFlags.intEnv：小数回退 fallback（仅整数合法）', () => {
  assert.strictEqual(RuntimeFlags.intEnv(KEY, 7, 1, envOf('3.5')), 7);
});

test('RuntimeFlags.intEnv：低于 min 回退 fallback', () => {
  assert.strictEqual(RuntimeFlags.intEnv(KEY, 7, 1, envOf('0')), 7);
});

test('RuntimeFlags.intEnv：合法整数生效（遵守 min 下限）', () => {
  assert.strictEqual(RuntimeFlags.intEnv(KEY, 7, 1, envOf('16')), 16);
  assert.strictEqual(RuntimeFlags.intEnv(KEY, 7, 10, envOf('16')), 16);
});
