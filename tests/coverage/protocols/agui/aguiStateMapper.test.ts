/**
 * 覆盖率补测：`AgUiStateMapper`（首个状态发快照，后续发 JSON Patch 增量）。
 *
 * 断言口径：无变化不发空 delta；显式 `undefined` 表示删除键；基线是深拷贝。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { AgUiJsonPatch } from '../../../../src/protocols/agui/aguiJsonPatch.ts';
import type { AgUiStateDeltaEvent } from '../../../../src/protocols/agui/aguiProtocol/agUiStateDeltaEvent.ts';
import type { AgUiStateSnapshotEvent } from '../../../../src/protocols/agui/aguiProtocol/agUiStateSnapshotEvent.ts';
import { AgUiStateMapper } from '../../../../src/protocols/agui/aguiStateMapper.ts';

test('首个变化发 STATE_SNAPSHOT，之后发 STATE_DELTA', () => {
  const mapper = new AgUiStateMapper(new AgUiJsonPatch());
  const first = mapper.update('todos', [{ content: 'a' }]);
  assert.equal(first.length, 1);
  const snapshot = first[0] as AgUiStateSnapshotEvent;
  assert.equal(snapshot.type, 'STATE_SNAPSHOT');
  assert.deepEqual(snapshot.snapshot, { todos: [{ content: 'a' }] });
  assert.equal(typeof snapshot.timestamp, 'number');

  const second = mapper.update('plan', { title: 'T' });
  const delta = second[0] as AgUiStateDeltaEvent;
  assert.equal(delta.type, 'STATE_DELTA');
  assert.deepEqual(delta.delta, [{ op: 'add', path: '/plan', value: { title: 'T' } }]);
});

test('状态未变化时返回空数组（不发空 delta）', () => {
  const mapper = new AgUiStateMapper(new AgUiJsonPatch());
  mapper.update('a', { x: 1 });
  assert.deepEqual(mapper.update('a', { x: 1 }), []);
});

test('update(undefined) 删除键 → 增量 remove', () => {
  const mapper = new AgUiStateMapper(new AgUiJsonPatch());
  mapper.update('a', 1);
  const removed = mapper.update('a', undefined);
  assert.deepEqual((removed[0] as AgUiStateDeltaEvent).delta, [
    { op: 'remove', path: '/a' },
  ]);
});

test('replace：值为 undefined 的键视为不存在', () => {
  const mapper = new AgUiStateMapper(new AgUiJsonPatch());
  mapper.update('a', 1);
  assert.deepEqual(mapper.replace({ a: 1, b: undefined }), []);
  const added = mapper.replace({ a: 1, b: 2 });
  assert.deepEqual((added[0] as AgUiStateDeltaEvent).delta, [
    { op: 'add', path: '/b', value: 2 },
  ]);
});

test('replace({}) 清空全部键', () => {
  const mapper = new AgUiStateMapper(new AgUiJsonPatch());
  mapper.update('a', 1);
  mapper.update('b', 2);
  const cleared = mapper.replace({});
  assert.deepEqual((cleared[0] as AgUiStateDeltaEvent).delta, [
    { op: 'remove', path: '/a' },
    { op: 'remove', path: '/b' },
  ]);
});

test('快照基线是拷贝：调用方事后改原对象不污染已同步状态', () => {
  const mapper = new AgUiStateMapper(new AgUiJsonPatch());
  const todos = [{ content: 'a' }];
  mapper.update('todos', todos);
  todos[0] = { content: 'mutated' };
  assert.deepEqual(mapper.update('todos', [{ content: 'a' }]), []);
});

test('无法结构化克隆的值：clone 回落原引用但仍能产出增量', () => {
  const mapper = new AgUiStateMapper(new AgUiJsonPatch());
  const first = mapper.update('fn', () => 1);
  assert.equal((first[0] as AgUiStateSnapshotEvent).type, 'STATE_SNAPSHOT');
  const second = mapper.update('fn', () => 2);
  const delta = second[0] as AgUiStateDeltaEvent;
  assert.equal(delta.delta.length, 1);
  assert.equal(delta.delta[0]?.op, 'replace');
  assert.equal(delta.delta[0]?.path, '/fn');
  assert.equal((delta.delta[0] as { value: unknown }).value instanceof Function, true);
});

