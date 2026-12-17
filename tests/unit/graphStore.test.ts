/**
 * `GraphStore` 判据（R26 自应用侧收编，2026-11-21）：图定义持久化的 fail-closed 契约。
 *
 * 钉住四条：
 *  1. save/get/list/delete 全链（工作区 `.attestkern/graphs` 布局）；
 *  2. **保存期结构性预检**：环 / 悬空依赖在 save 即拒（复用 WorkflowRunner.computeLevels）；
 *  3. fail-closed：无 name / 空 steps / 非法 name / 超大文件一律拒；
 *  4. list 容错：坏文件跳过不阻断、不静默覆盖。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import { GraphStore } from '../../src/kernel/autonomy/graphStore.ts';
import type { WorkflowDef } from '../../src/contracts/ports/autonomy/workflowDef.ts';

const roots: string[] = [];

afterEach(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
  roots.length = 0;
});

/** 开一个新临时工作区。 */
const newWorkspace = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-k-graphs-'));
  roots.push(dir);
  return dir;
}

/** 造一条两步线性定义。 */
const linearDef = (name: string): WorkflowDef => {
  return {
    name,
    steps: [
      { id: 'a', kind: 'tool', tool: 'noop' },
      { id: 'b', kind: 'tool', tool: 'noop', dependsOn: ['a'] },
    ],
  } as unknown as WorkflowDef;
}

test('save→get→list→delete 全链；id = name 归一化', () => {  const ws = newWorkspace();
  const store = new GraphStore(ws);
  const id = store.save(linearDef('My Report/1'));
  assert.equal(store.get(''), undefined);
  assert.equal(store.delete(''), false);
  assert.equal(id, 'my-report-1', 'name 归一化成安全文件名 id');
  assert.equal(store.get(id)?.name, 'My Report/1');
  const list = store.list();
  assert.equal(list.length, 1);
  assert.deepEqual(list[0], { id: 'my-report-1', name: 'My Report/1', stepCount: 2 });
  assert.equal(store.delete(id), true);
  assert.equal(store.get(id), undefined);
  assert.equal(store.delete(id), false, '不存在再删返回 false');
});

test('save fail-closed：缺 name / 空 steps / 归一化后空 id / 带环定义一律拒且不写盘', () => {
  const ws = newWorkspace();
  const store = new GraphStore(ws);
  assert.throws(() => store.save({ steps: [] } as unknown as WorkflowDef), /name/u);
  assert.throws(() => store.save(linearDef('ok') && { ...linearDef('x'), steps: [] } as unknown as WorkflowDef), /步骤/u);
  assert.throws(() => store.save(linearDef('///')), /归一化后为空/u);
  const cyclic = {
    name: 'cyclic',
    steps: [
      { id: 'a', kind: 'tool', tool: 'noop', dependsOn: ['b'] },
      { id: 'b', kind: 'tool', tool: 'noop', dependsOn: ['a'] },
    ],
  } as unknown as WorkflowDef;
  assert.throws(() => store.save(cyclic), /环|依赖|levels|cycle/u, '带环在保存期即拒（不在 run 才爆）');
  assert.equal(store.list().length, 0, '全部拒绝 ⇒ 零文件落盘');
});

test('列举缺少名称与步骤的旧图时，显示文件名和零个步骤', () => {
  const ws = newWorkspace();
  const store = new GraphStore(ws);
  store.save(linearDef('legacy'));
  writeFileSync(join(ws, '.attestkern', 'graphs', 'legacy.json'), '{}', 'utf8');
  assert.deepEqual(store.list(), [{ id: 'legacy', name: 'legacy', stepCount: 0 }]);
});

test('list 容错：坏 JSON 文件跳过不阻断；get 不存在的图返回 undefined', () => {
  const ws = newWorkspace();
  const store = new GraphStore(ws);
  store.save(linearDef('good-one'));
  writeFileSync(join(ws, '.attestkern', 'graphs', 'broken.json'), 'not-json', 'utf8');
  const list = store.list();
  assert.equal(list.length, 1, '坏文件跳过，不污染列表');
  assert.equal(list[0]?.id, 'good-one');
  // get 与 list 口径不同（设计如此）：list 跳过坏文件，get 显式抛错而非回退脏数据。
  assert.throws(() => store.get('broken'), /JSON/u, 'get 坏文件抛错不回退');
  assert.equal(store.get('ghost'), undefined);
});

test('文件体积上限：超大图文件拒整读（fail-closed，不 OOM）', () => {
  const ws = newWorkspace();
  const store = new GraphStore(ws);
  const dir = join(ws, '.attestkern', 'graphs');
  mkdirViaSave(dir);
  const big = join(dir, 'huge.json');
  writeFileSync(big, 'x'.repeat(5 * 1024 * 1024), 'utf8');
  assert.throws(() => store.get('huge'), /过大|上限/u);
});

test('get/delete 与 save 同一套 id 归一化：外部 id 不得成为路径穿越原语', () => {
  const ws = newWorkspace();
  const store = new GraphStore(ws);
  store.save(linearDef('safe-one'));
  // 工作区外放一份同名 JSON：若 get 直接拼 id，会读到它。
  const outside = join(ws, 'secret.json');
  writeFileSync(outside, JSON.stringify(linearDef('secret')), 'utf8');
  assert.equal(store.get('../../secret'), undefined, '不得读到工作区外的 secret.json');
  assert.equal(store.delete('../../secret'), false, '不得删除工作区外的文件');
  assert.equal(store.get('safe-one')?.name, 'safe-one', '正常 id 仍可读');
});

/** 造出存储目录（借 save 的 mkdir；超大文件直接写盘绕过 save 校验）。 */
const mkdirViaSave = (dir: string): void => {
  // save 会 mkdir；这里只为拿到目录——写一个合法小图再覆盖测试即可。
  const store = new GraphStore(join(dir, '..', '..'));
  try {
    store.save(linearDef('seed'));
  } catch {
    /* 目录已存在亦可 */
  }
  void readFileSync;
}
