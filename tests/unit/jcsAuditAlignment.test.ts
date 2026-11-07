// M29 审计域 canonical 合并判据——内核 Jcs 成为审计哈希的**单一序列化真源**。
//
// 背景（M26 遗留闭环项）：应用侧 AuditCanonical 是「RFC 8785 子集 + 宽松改写」的第二实现
// （NaN→null、Date→{}、数组 undefined→null 静默改写），内核 Jcs 是全量 RFC 8785 且 fail-closed。
// 逐字节对齐结论：**JSON 合法值域内两侧输出恒同**（键序同为 UTF-16 码元 sort、字符串转义同为
// JSON.stringify 语义、数字同为 Number::toString 含 -0→"0"）；差异只出现在 JSON 非法值上——
// 宽松改写会让哈希盖住被篡改的值，fail-closed 才是审计信任面的正确语义。
//
// 覆盖：① 历史逐字 golden（JSON 合法边缘矩阵，期望值 = 历史 AuditCanonical 语义的产物）；
// ② 深度护栏（M29 补齐，口径 = 历史实现 MAX_DEPTH=64）；③ fail-closed 矩阵（宽松改写路径
// 全部转为显式抛错）；④ audit 链头哈希稳定性（同一条 golden 记录，链头哈希迁移前后不变）。
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { Jcs, JcsError } from '../../src/kernel/receipts/jcs.ts';

test('Jcs：JSON 合法边缘矩阵逐字 golden（= 历史 AuditCanonical 语义的产物，审计输入全值域）', () => {
  // 期望值按历史 AuditCanonical 的规则独立推导（键序 UTF-16 sort / JSON.stringify 转义与数字）。
  const matrix: readonly { readonly value: unknown; readonly expected: string }[] = [
    { value: null, expected: 'null' },
    { value: true, expected: 'true' },
    { value: 42, expected: '42' },
    { value: -0, expected: '0' }, // Number::toString 口径
    { value: 1.5e21, expected: '1.5e+21' },
    { value: 'text', expected: '"text"' },
    { value: '', expected: '""' },
    { value: '引号"与\\反斜杠', expected: '"引号\\"与\\\\反斜杠"' },
    { value: { b: 1, a: 2 }, expected: '{"a":2,"b":1}' }, // 键序排序
    { value: { '键': '值', 'z': [1, { c: null }] }, expected: '{"z":[1,{"c":null}],"键":"值"}' }, // UTF-16 码元序：z(U+007A) < 键(U+952E)
    { value: [3, 1, 2], expected: '[3,1,2]' }, // 数组保序
    { value: [], expected: '[]' },
    { value: {}, expected: '{}' },
    { value: { deep: { deeper: { deepest: [true, false, null] } } }, expected: '{"deep":{"deeper":{"deepest":[true,false,null]}}}' },
    { value: { emoji: '🌟', surrogate: '\uD83D' }, expected: '{"emoji":"🌟","surrogate":"\\ud83d"}' }, // 合法代理对保留 / 孤立代理转义
    { value: { ctrl: 'a\u0000b\u001fc' }, expected: '{"ctrl":"a\\u0000b\\u001fc"}' },
  ];
  for (const { value, expected } of matrix) {
    assert.equal(Jcs.serialize(value), expected, JSON.stringify(value));
  }
  // undefined 对象字段跳过（JSON.stringify 同语义，历史实现一致）。
  assert.equal(Jcs.serialize({ a: 1, ghost: undefined }), '{"a":1}');
});

test('Jcs：深度护栏 64 层（历史 MAX_DEPTH 口径）——65 层抛错、64 层通过、循环引用炸不出栈', () => {
  const build = (n: number): unknown => {
    let node: unknown = null;
    for (let i = 0; i < n; i++) node = { child: node };
    return node;
  };
  // 64 层对象嵌套（根为第 0 层）以内：与 JSON.stringify 同构，正常序列化。
  assert.equal(Jcs.serialize(build(63)), JSON.stringify(build(63)));
  // 第 65 层起 fail-closed（历史实现同口径：depth > 64 即抛）。
  assert.throws(() => Jcs.serialize(build(65)), JcsError);
  assert.throws(() => Jcs.serialize(build(65)), /嵌套超过/u);
  // 循环引用：以前会无限递归炸栈（RangeError），现在是可读的 fail-closed。
  const cyclic: Record<string, unknown> = { name: 'loop' };
  cyclic['self'] = cyclic;
  assert.throws(() => Jcs.serialize(cyclic), JcsError);
  // 深度阈值对数组的嵌套同样生效（程序化构造 65 层数组嵌套）。
  let deepArray: unknown = 'x';
  for (let i = 0; i < 65; i++) deepArray = [deepArray];
  assert.throws(() => Jcs.serialize(deepArray), JcsError);
});

test('Jcs：fail-closed 矩阵——历史宽松改写路径全部显式抛错（审计哈希不得盖住被改写的值）', () => {
  // NaN/Infinity：历史 AuditCanonical 会 JSON.stringify 成 null（静默改写），现在拒绝。
  assert.throws(() => Jcs.serialize({ score: Number.NaN }), /NaN\/Infinity/u);
  assert.throws(() => Jcs.serialize({ score: Number.POSITIVE_INFINITY }), /NaN\/Infinity/u);
  // 非纯对象：历史会把 Date 序列化成 {}（哈希盖住空对象），现在拒绝。
  assert.throws(() => Jcs.serialize({ at: new Date(0) }), /不是纯 JSON 对象/u);
  // 顶层数组里的 undefined：历史写 null，现在拒绝（JSON 值域外）。
  assert.throws(() => Jcs.serialize([undefined]), /不是合法 JSON 值/u);
  // bigint / 函数：同样拒绝。
  assert.throws(() => Jcs.serialize({ id: 1n }), /不是合法 JSON 值/u);
  assert.throws(() => Jcs.serialize({ fn: () => 1 }), /不是合法 JSON 值/u);
});

test('审计链头稳定性：同一条 golden 记录的规范字节与链头哈希迁移前后不变', () => {
  // 一条典型审计记录（JSON 解析产物 = 审计输入全值域：字符串键序 / 嵌套 / 数字 / 布尔 / null）。
  const record = {
    timestamp: '2026-11-07T00:00:00.000Z',
    actor: 'agent',
    action: 'file.write',
    target: 'src/app.ts',
    zeta: '尾键',
    alpha: '首键',
    meta: { tool: 'write_file', lines: 42, ok: true, parent: null },
    tags: ['write', 'src'],
  };
  const canonical = Jcs.serialize(record);
  // 历史 AuditCanonical 语义的期望字节：键序排序 + JSON.stringify 值 —— 按规则独立构造。
  const expected =
    '{"action":"file.write","actor":"agent","alpha":"首键","meta":{"lines":42,"ok":true,"parent":null,"tool":"write_file"},"tags":["write","src"],"target":"src/app.ts","timestamp":"2026-11-07T00:00:00.000Z","zeta":"尾键"}';
  assert.equal(canonical, expected);
  // 链头哈希：SHA256(canonical)，迁移前后必须逐字节一致（历史审计报告可验性不变）。
  assert.equal(
    createHash('sha256').update(canonical, 'utf8').digest('hex'),
    createHash('sha256').update(expected, 'utf8').digest('hex'),
  );
});
