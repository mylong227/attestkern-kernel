/**
 * `ToolArgumentParser` 判据（2026-11-15，M80）：跨模型 wire 畸形的确定性修复。
 *
 * 重点钉住两类安全性质：
 *  1. 修复只能动**结构层**（围栏/尾逗号/括号），绝不改字符串内容；
 *  2. 修不好时 fail-closed（error 非空、args 为空），不拼一个「看起来合法」的对象。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ToolArgumentParser } from '../../src/kernel/adapters/model/toolArgumentParser.ts';

test('模型直接返回对象时保留参数，数组和基础值携带诊断且不进入执行参数', () => {
  assert.deepEqual(ToolArgumentParser.parseWireArguments({ path: 'a' }), { arguments: { path: 'a' } });
  for (const value of [[], 1, false]) {
    const parsed = ToolArgumentParser.parseWireArguments(value);
    assert.deepEqual(parsed.arguments, {});
    assert.match(parsed.error ?? '', /不是对象/);
  }
});

test('合法 JSON：原样返回且不标 repaired', () => {
  const parsed = ToolArgumentParser.parseDetailed('{"path":"src/a.ts","line":3}');
  assert.deepEqual(parsed.arguments, { path: 'src/a.ts', line: 3 });
  assert.equal(parsed.repaired, undefined);
  assert.equal(parsed.error, undefined);
});

test('围栏 + 尾逗号 + 单引号：确定性修复', () => {
  const parsed = ToolArgumentParser.parseDetailed("```json\n{'path':'a/b','line':1,}\n```");
  assert.deepEqual(parsed.arguments, { path: 'a/b', line: 1 });
  assert.equal(parsed.repaired, true);
});

test('截断的字符串与括号：可补全', () => {
  const parsed = ToolArgumentParser.parseDetailed('{"path":"a/b');
  assert.deepEqual(parsed.arguments, { path: 'a/b' });
  assert.equal(parsed.repaired, true);
});

test('字符串内的 ", }" 不被尾逗号修复篡改', () => {
  const parsed = ToolArgumentParser.parseDetailed('{"text":"a, }b",}');
  assert.equal(parsed.repaired, true);
  assert.deepEqual(parsed.arguments, { text: 'a, }b' }, '修复不得改动字符串内容');
});

test('括号类型不匹配：判不可修复（fail-closed）', () => {
  const parsed = ToolArgumentParser.parseDetailed('{"a":1]');
  assert.deepEqual(parsed.arguments, {});
  assert.ok(parsed.error !== undefined, '必须给出可行动错误，而不是猜一个对象');
});

test('数组根不是参数对象：判不可修复', () => {
  const parsed = ToolArgumentParser.parseDetailed('[1,2,3]');
  assert.deepEqual(parsed.arguments, {});
  assert.ok(parsed.error !== undefined);
});
