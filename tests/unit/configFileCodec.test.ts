/**
 * 配置文件嵌套 schema 编解码判据：扁平兼容、嵌套展平、未知键 fail-closed、写回分组。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ConfigFileCodec } from '../../src/kernel/config/configFileCodec.ts';

test('ConfigFileCodec.flatten：嵌套段展平为 FileConfig', () => {
  const flat = ConfigFileCodec.flatten(
    {
      model: { model: 'deepseek-flash', reasoning: 'high', apiKey: 'k' },
      approval: { approval: 'guardian' },
      ui: { locale: 'zh', chatMode: 'queue' },
      agent: { maxSteps: 12 },
    },
    'test.json',
  );
  assert.deepEqual(flat, {
    model: 'deepseek-flash',
    reasoning: 'high',
    apiKey: 'k',
    approval: 'guardian',
    locale: 'zh',
    chatMode: 'queue',
    maxSteps: 12,
  });
});

test('ConfigFileCodec.flatten：旧扁平文件仍可读', () => {
  const flat = ConfigFileCodec.flatten({ model: 'x', maxSteps: 3 }, 'test.json');
  assert.equal(flat.model, 'x');
  assert.equal(flat.maxSteps, 3);
});

test('ConfigFileCodec.flatten：未知段/未知键/混用一律抛错', () => {
  assert.throws(() => ConfigFileCodec.flatten({ nope: {} }, 'test.json'), /未知配置键/);
  assert.throws(
    () => ConfigFileCodec.flatten({ model: { nope: 1 } }, 'test.json'),
    /未知键/,
  );
  assert.throws(
    () => ConfigFileCodec.flatten({ model: 'x', agent: { maxSteps: 1 } }, 'test.json'),
    /不能混用/,
  );
});

test('ConfigFileCodec.nest：扁平写回为语义段并省略空段', () => {
  const nested = ConfigFileCodec.nest({
    model: 'x',
    apiKeyDpapi: 'cipher',
    maxSteps: 5,
    locale: 'en',
  });
  assert.deepEqual(nested, {
    model: { apiKeyDpapi: 'cipher', model: 'x' },
    ui: { locale: 'en' },
    agent: { maxSteps: 5 },
  });
});
