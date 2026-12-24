/**
 * `KernelEnv` 单入口判据：登记名读取、默认值回落、布尔/整数解析与进程环境引用。
 *
 * 只操作 `ENV.agentsSkills` 并在 finally 恢复，避免污染同 worker 的其它用例。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { KernelEnv } from '../../src/kernel/config/kernelEnv.ts';
import { ENV } from '../../src/contracts/ports/config/envName.ts';
import { ENV_MAP } from '../../src/kernel/config/configError/configErrorValues.ts';

const KEY = ENV.agentsSkills;

const withEnv = (value: string | undefined, body: () => void): void => {
  const previous = process.env[KEY];
  if (value === undefined) delete process.env[KEY];
  else process.env[KEY] = value;
  try {
    body();
  } finally {
    if (previous === undefined) delete process.env[KEY];
    else process.env[KEY] = previous;
  }
};

test('KernelEnv.current 返回进程环境引用（不复制）', () => {
  assert.equal(KernelEnv.current(), process.env);
});

test('KernelEnv.raw：未设置为 undefined，设置后原样返回', () => {
  withEnv(undefined, () => assert.equal(KernelEnv.raw(KEY), undefined));
  withEnv('  value  ', () => assert.equal(KernelEnv.raw(KEY), '  value  '));
});

test('KernelEnv.text：去空白；空串/未设置回落默认值', () => {
  withEnv(undefined, () => assert.equal(KernelEnv.text(KEY, 'fallback'), 'fallback'));
  withEnv('   ', () => assert.equal(KernelEnv.text(KEY, 'fallback'), 'fallback'));
  withEnv('  x  ', () => assert.equal(KernelEnv.text(KEY, 'fallback'), 'x'));
});

test('KernelEnv.int：合法整数生效；非整数/低于 min 回落', () => {
  withEnv('16', () => assert.equal(KernelEnv.int(KEY, 7), 16));
  withEnv('16', () => assert.equal(KernelEnv.int(KEY, 7, 10), 16));
  withEnv('0', () => assert.equal(KernelEnv.int(KEY, 7, 1), 7));
  withEnv('3.5', () => assert.equal(KernelEnv.int(KEY, 7), 7));
  withEnv('abc', () => assert.equal(KernelEnv.int(KEY, 7), 7));
  withEnv(undefined, () => assert.equal(KernelEnv.int(KEY, 7), 7));
});

test('KernelEnv.bool：真/假词表；未知值回落默认值', () => {
  for (const value of ['1', 'true', 'YES', 'on']) {
    withEnv(value, () => assert.equal(KernelEnv.bool(KEY, false), true, value));
  }
  for (const value of ['0', 'false', 'NO', 'off']) {
    withEnv(value, () => assert.equal(KernelEnv.bool(KEY, true), false, value));
  }
  withEnv('maybe', () => assert.equal(KernelEnv.bool(KEY, true), true));
  withEnv(undefined, () => assert.equal(KernelEnv.bool(KEY, false), false));
});

test('ENV_MAP 的每个环境变量名都登记在 ENV（键引用常量，不重写字面量）', () => {
  const registered = new Set<string>(Object.values(ENV));
  for (const name of Object.keys(ENV_MAP)) {
    assert.ok(registered.has(name), `ENV_MAP 引用了未登记的环境变量名「${name}」`);
  }
});
