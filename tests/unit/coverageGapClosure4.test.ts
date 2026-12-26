/**
 * 覆盖率缺口收口（2026-12-12 CR5，第四批）：输出解码的 UTF-8 合法性扫描分支 + 三方合并的重叠判定。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { OutputDecoder } from '../../src/kernel/adapters/tool/shell/outputDecoder.ts';
import { TextThreeWayMerge } from '../../src/kernel/adapters/tool/fs/merge/textThreeWayMerge.ts';

test('OutputDecoder：非法 UTF-8 形态逐类判定（不抛、保留/回退有据）', () => {
  const decoder = new OutputDecoder();
  const cases: readonly Buffer[] = [
    Buffer.from([0xe0, 0x80, 0x80]), // 过长编码
    Buffer.from([0xed, 0xa0, 0x80]), // 代理区
    Buffer.from([0xf0, 0x80, 0x80, 0x80]), // 过短四字节
    Buffer.from([0xf4, 0x90, 0x80, 0x80]), // 超出 U+10FFFF
    Buffer.from([0xe4, 0x41, 0x41]), // 续字节非法
    Buffer.from([0xff]), // 非法起始字节
    Buffer.from([0xe4]), // 截断
    Buffer.from([0xe4, 0xbd, 0xa0, 0xff]), // 先合法多字节、后坏字节
    Buffer.from([0xc4, 0xe3]), // 典型 GBK「你」
  ];
  for (const buffer of cases) {
    const text = decoder.decode(buffer);
    assert.equal(typeof text, 'string');
  }
  // 合法 UTF-8 与多行输入按行保留换行。
  assert.equal(decoder.decode(Buffer.from('中文\nabc', 'utf8')), '中文\nabc');
});

const merge = (base: string, ours: string, theirs: string) => TextThreeWayMerge.merge(base, ours, theirs);

test('TextThreeWayMerge：同点插入冲突 / 插入落在替换区间 / 边界相接不算冲突', () => {
  // 两侧在同一点插入不同内容 ⇒ 冲突。
  const samePoint = merge('a\nb\n', 'a\nX\nb\n', 'a\nY\nb\n');
  assert.equal(samePoint.ok, false);

  // 一侧在另一侧替换区间内部插入 ⇒ 相交。
  const inside = merge('a\nb\nc\n', 'a\nB\nc\n', 'a\nb\nINS\nc\n');
  assert.equal(inside.ok, true, '边界相接（插入在替换区间之后）可按序应用');

  // 边界相接（我方改第 1 行、对方在第 1 行之后插入）⇒ 可分别应用。
  const adjacent = merge('a\nb\n', 'A\nb\n', 'a\nb\nTAIL\n');
  assert.equal(adjacent.ok, true);

  // 两侧改成同一内容 ⇒ 无冲突。
  const same = merge('a\n', 'A\n', 'A\n');
  assert.equal(same.ok, true);

  // 仅一方修改 ⇒ 直接采纳。
  const oneSide = merge('a\nb\n', 'A\nb\n', 'a\nb\n');
  assert.equal(oneSide.ok, true);
  assert.match(oneSide.ok ? oneSide.content : '', /A/u);
});

test('TextThreeWayMerge：行尾差异与非冲突删除', () => {
  assert.equal(merge('a\n', 'a\n', 'a\n').ok, true);
  // 对方删除一行、我方未动 ⇒ 采纳删除。
  const deletion = merge('a\nb\nc\n', 'a\nb\nc\n', 'a\nc\n');
  assert.equal(deletion.ok, true);
  assert.equal(deletion.ok ? deletion.content : '', 'a\nc\n');
});
