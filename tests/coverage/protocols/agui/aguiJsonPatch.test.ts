/**
 * 覆盖率补测：`AgUiJsonPatch`（RFC 6902 最小生成器）。
 *
 * 断言口径：增/删/改三种操作齐全、数组整体替换、深比较相等时不产补丁、JSON Pointer 转义。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { AgUiJsonPatch } from '../../../../src/protocols/agui/aguiJsonPatch.ts';

const patch = new AgUiJsonPatch();

test('值相等不产补丁（原始值 / 嵌套对象 / 数组深比较）', () => {
  assert.deepEqual(patch.diff(undefined, undefined), []);
  assert.deepEqual(patch.diff(null, null), []);
  assert.deepEqual(patch.diff(1, 1), []);
  assert.deepEqual(patch.diff('a', 'a'), []);
  assert.deepEqual(patch.diff({ a: { b: [1, 2] } }, { a: { b: [1, 2] } }), []);
  assert.deepEqual(patch.diff([{ x: 1 }], [{ x: 1 }]), []);
});

test('顶层原始值变化 → 根路径 replace', () => {
  assert.deepEqual(patch.diff(1, 2), [{ op: 'replace', path: '', value: 2 }]);
  assert.deepEqual(patch.diff('a', null), [{ op: 'replace', path: '', value: null }]);
});

test('对象键新增 / 删除 / 递归替换', () => {
  assert.deepEqual(patch.diff({ a: 1 }, { a: 1, b: 2 }), [
    { op: 'add', path: '/b', value: 2 },
  ]);
  assert.deepEqual(patch.diff({ a: 1, b: 2 }, { a: 1 }), [{ op: 'remove', path: '/b' }]);
  assert.deepEqual(patch.diff({ a: 1 }, { a: 2 }), [
    { op: 'replace', path: '/a', value: 2 },
  ]);
  assert.deepEqual(patch.diff({ nested: { a: 1 } }, { nested: { a: 1, b: 3 } }), [
    { op: 'add', path: '/nested/b', value: 3 },
  ]);
});

test('值为 undefined 的键视为不存在（不产无意义操作）', () => {
  assert.deepEqual(patch.diff({ a: undefined }, { a: undefined }), []);
  assert.deepEqual(patch.diff({ a: undefined }, { b: 1 }), [
    { op: 'add', path: '/b', value: 1 },
  ]);
  assert.deepEqual(patch.diff({ a: 1 }, { a: undefined }), [{ op: 'remove', path: '/a' }]);
});

test('数组按整体 replace（长度或元素变化）', () => {
  assert.deepEqual(patch.diff({ list: [1, 2] }, { list: [1, 2, 3] }), [
    { op: 'replace', path: '/list', value: [1, 2, 3] },
  ]);
  assert.deepEqual(patch.diff({ list: [1, 2] }, { list: [2, 1] }), [
    { op: 'replace', path: '/list', value: [2, 1] },
  ]);
  assert.deepEqual(patch.diff([1], [1, 2]), [{ op: 'replace', path: '', value: [1, 2] }]);
});

test('对象 ↔ 数组形态变化 → 整体 replace', () => {
  assert.deepEqual(patch.diff({ a: 1 }, [1]), [{ op: 'replace', path: '', value: [1] }]);
  assert.deepEqual(patch.diff([1], { a: 1 }), [{ op: 'replace', path: '', value: { a: 1 } }]);
  assert.deepEqual(patch.diff({ a: 1 }, null), [{ op: 'replace', path: '', value: null }]);
});

test('JSON Pointer 转义 ~ 与 /', () => {
  assert.deepEqual(patch.diff({ 'a/b': 1 }, { 'a/b': 2 }), [
    { op: 'replace', path: '/a~1b', value: 2 },
  ]);
  assert.deepEqual(patch.diff({ 'a~b': 1 }, { 'a~b': 2, 'x/y~z': true }), [
    { op: 'replace', path: '/a~0b', value: 2 },
    { op: 'add', path: '/x~1y~0z', value: true },
  ]);
});

test('深比较覆盖键数不同 / 缺键 / 嵌套数组长度不同', () => {
  assert.deepEqual(patch.diff({ a: 1 }, { a: 1, b: 2 }), [
    { op: 'add', path: '/b', value: 2 },
  ]);
  assert.deepEqual(patch.diff({ a: { b: 1 } }, { a: { c: 1 } }), [
    { op: 'remove', path: '/a/b' },
    { op: 'add', path: '/a/c', value: 1 },
  ]);
  assert.deepEqual(patch.diff([1, 2, 3], [1, 2]), [
    { op: 'replace', path: '', value: [1, 2] },
  ]);
});

test('操作顺序按「旧键在前、新键追加」的键序生成', () => {
  const ops = patch.diff({ keep: 1, gone: 2 }, { keep: 1, added: 3 });
  assert.deepEqual(ops, [
    { op: 'remove', path: '/gone' },
    { op: 'add', path: '/added', value: 3 },
  ]);
});
