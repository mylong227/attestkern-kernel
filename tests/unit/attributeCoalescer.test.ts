import assert from 'node:assert/strict';
import { test } from 'vitest';
import { AttributeCoalescer } from '../../src/kernel/observability/attributeCoalescer.ts';
import type { CoalescableAttribute } from '../../src/kernel/observability/attributeCoalescer/coalescableAttribute.ts';
import { MIGRATING_GEN_AI_KEYS } from '../../src/kernel/observability/genAiSemconv.ts';

const FIELD = {
  primary: MIGRATING_GEN_AI_KEYS.providerName,
  legacy: MIGRATING_GEN_AI_KEYS.system,
};
const attr = (key: string, value: unknown): CoalescableAttribute => ({ key, value });

test('无效属性、空值或空白新字段不能覆盖有效的旧字段', () => {
  const fields = [null, 1, { key: 12 }, attr(FIELD.primary, null), attr(FIELD.primary, 4),
    attr(FIELD.primary, '  '), attr(FIELD.legacy, 'local')] as readonly CoalescableAttribute[];
  assert.deepEqual(AttributeCoalescer.coalesce(fields, FIELD), { value: 'local', source: 'legacy', conflict: false });
  assert.deepEqual(AttributeCoalescer.normalize(fields, [FIELD]), [attr(FIELD.primary, { stringValue: 'local' })]);
});

test('只有新键 → 取新值', () => {
  const r = AttributeCoalescer.coalesce([attr(FIELD.primary, { stringValue: 'openai' })], FIELD);
  assert.equal(r.value, 'openai');
  assert.equal(r.source, 'primary');
  assert.equal(r.conflict, false);
});

test('只有旧键 → 回落旧值', () => {
  const r = AttributeCoalescer.coalesce([attr(FIELD.legacy, { stringValue: 'openai' })], FIELD);
  assert.equal(r.value, 'openai');
  assert.equal(r.source, 'legacy');
  assert.equal(r.conflict, false);
});

test('两键并存且值相同 → 取新值、无冲突', () => {
  const r = AttributeCoalescer.coalesce([
    attr(FIELD.primary, { stringValue: 'openai' }),
    attr(FIELD.legacy, { stringValue: 'openai' }),
  ], FIELD);
  assert.equal(r.value, 'openai');
  assert.equal(r.source, 'primary');
  assert.equal(r.conflict, false);
});

test('两键并存且值不同 → 取新值、标冲突，绝不求和/拼接', () => {
  const r = AttributeCoalescer.coalesce([
    attr(FIELD.primary, { stringValue: 'anthropic' }),
    attr(FIELD.legacy, { stringValue: 'openai' }),
  ], FIELD);
  assert.equal(r.value, 'anthropic');
  assert.equal(r.source, 'primary');
  assert.equal(r.conflict, true);
  assert.notEqual(r.value, 'anthropicopenai');
});

test('新键空串/非字符串 → 回落旧键', () => {
  const emptyPrimary = AttributeCoalescer.coalesce([
    attr(FIELD.primary, { stringValue: '  ' }),
    attr(FIELD.legacy, { stringValue: 'openai' }),
  ], FIELD);
  assert.equal(emptyPrimary.value, 'openai');
  assert.equal(emptyPrimary.source, 'legacy');
  const numeric = AttributeCoalescer.coalesce([
    attr(FIELD.primary, { intValue: 42 }),
    attr(FIELD.legacy, 'openai'),
  ], FIELD);
  assert.equal(numeric.value, 'openai');
});

test('两键均缺失 / 属性数组非法 → source=none（fail-closed）', () => {
  const none = AttributeCoalescer.coalesce([attr('gen_ai.request.model', { stringValue: 'gpt-4' })], FIELD);
  assert.equal(none.value, undefined);
  assert.equal(none.source, 'none');
  const bad = AttributeCoalescer.coalesce(undefined, FIELD);
  assert.equal(bad.source, 'none');
});

test('重复键取首个非空值（确定性，不受顺序抖动影响首个命中）', () => {
  const r = AttributeCoalescer.coalesce([
    attr(FIELD.primary, { stringValue: 'first' }),
    attr(FIELD.primary, { stringValue: 'second' }),
  ], FIELD);
  assert.equal(r.value, 'first');
});

test('normalize：OTLP 导出边界消费侧归并，旧键不残留且非目标键保留', () => {
  const normalized = AttributeCoalescer.normalize([
    attr(FIELD.legacy, { stringValue: 'openai' }),
    attr('gen_ai.request.model', { stringValue: 'gpt-4' }),
    attr(FIELD.primary, { stringValue: 'anthropic' }),
  ], [FIELD]);
  assert.deepEqual(normalized, [
    { key: 'gen_ai.request.model', value: { stringValue: 'gpt-4' } },
    { key: FIELD.primary, value: { stringValue: 'anthropic' } },
  ]);
  assert.deepEqual(AttributeCoalescer.normalize(undefined, [FIELD]), []);
});
