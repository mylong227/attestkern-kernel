/**
 * final 收口 · `src/kernel/adapters/todo/**`：分会话整表快照、last-write-wins、桶上限淘汰。
 *
 * 纯内存，无外部依赖；会话桶上限按 `MAX_SESSIONS` 实测触发。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { MemoryTodo } from '../../../../src/kernel/adapters/todo/memoryTodo.ts';
import type { TodoItem } from '../../../../src/contracts/ports/runtime/todo/todoItem.ts';

const item = (content: string): TodoItem => ({ content, status: 'pending' });

test('MemoryTodo：全局桶缺省归属、整表覆盖、返回副本不随外部突变', () => {
  const todo = new MemoryTodo();
  assert.equal(todo.name, 'memory');
  assert.deepEqual(todo.list(), [], '从未写入为空列表');

  const input = [item('a')];
  todo.snapshot(input);
  input.push(item('b'));
  assert.deepEqual(todo.list(), [item('a')], 'snapshot 拷贝输入，不受后续突变影响');

  todo.snapshot([item('c')]);
  assert.deepEqual(todo.list(), [item('c')], 'last-write-wins 整表覆盖');
});

test('MemoryTodo：不同会话分桶互不覆盖，未知会话返回空列表', () => {
  const todo = new MemoryTodo();
  todo.snapshot([item('parent')], 'sess-parent');
  todo.snapshot([item('child')], 'sess-child');
  todo.snapshot([item('global')]);
  assert.deepEqual(todo.list('sess-parent'), [item('parent')]);
  assert.deepEqual(todo.list('sess-child'), [item('child')]);
  assert.deepEqual(todo.list(), [item('global')]);
  assert.deepEqual(todo.list('missing'), []);
});

test('MemoryTodo：超过 MAX_SESSIONS 淘汰最早会话，全局桶永不牺牲', () => {
  const todo = new MemoryTodo();
  // 全局桶最先登记（若按插入序淘汰，它会被第一个牺牲——这里钉住「跳过」分支）。
  todo.snapshot([item('keep')]);
  todo.snapshot([item('early')], 'sess-early');
  const total = MemoryTodo.MAX_SESSIONS + 8;
  for (let i = 0; i < total; i += 1) {
    todo.snapshot([item(`s-${String(i)}`)], `sess-${String(i)}`);
  }
  assert.deepEqual(todo.list(), [item('keep')], '全局桶不参与淘汰');
  assert.deepEqual(todo.list('sess-early'), [], '最早的会话桶被淘汰');
  const newest = total - 1;
  assert.deepEqual(todo.list(`sess-${String(newest)}`), [item(`s-${String(newest)}`)]);
});
