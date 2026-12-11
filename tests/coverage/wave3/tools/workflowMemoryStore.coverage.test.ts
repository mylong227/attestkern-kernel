/**
 * 覆盖补测：`adapters/memory/workflowMemoryStore.ts`（有界 JSONL workflow memory）。
 *
 * 用真实临时目录（前缀 `attestkern-cov-k-`）：归一化裁剪、去重、词重叠召回、CJK 2-gram、
 * 上限钳制、坏行跳过、形状守卫逐字段拒绝。
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, test } from 'vitest';

import { WorkflowMemoryStore } from '../../../../src/kernel/adapters/memory/workflowMemoryStore.ts';

const roots: string[] = [];
const tempRoot = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-cov-k-wfmem-'));
  roots.push(root);
  return root;
};
afterAll(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
});

test('remember：空任务 / 空步骤不落盘（返回后 read 为空）', async () => {
  const root = await tempRoot();
  const store = new WorkflowMemoryStore(root);
  await store.remember('   ', ['shell']);
  await store.remember('task', ['   ', '']);
  assert.deepEqual(await store.recall('task'), []);
});

test('remember/recall：归一化（trim / 截断 2000 / 步骤 trim+过滤+最多 50）', async () => {
  const root = await tempRoot();
  const now = new Date('2026-01-02T03:04:05.000Z');
  const store = new WorkflowMemoryStore(root, { now: () => now, path: join(root, 'wf.jsonl') });
  const longTask = `  word ${'x'.repeat(2_500)}  `;
  const steps = ['  a  ', '', '  b  ', ...Array.from({ length: 60 }, (_, i) => `s${String(i)}`)];
  await store.remember(longTask, steps);
  const [entry] = await store.recall('word');
  assert.ok(entry !== undefined);
  assert.equal(entry.task.length, 2_000);
  assert.equal(entry.steps.length, 50);
  assert.deepEqual(entry.steps.slice(0, 3), ['a', 'b', 's0']);
  assert.equal(entry.at, now.toISOString());
  assert.match(entry.id, /^[0-9a-f-]{36}$/u);
});

test('remember：同任务 + 同步骤去重（不新增）；步骤不同则各自一条', async () => {
  const root = await tempRoot();
  let tick = 0;
  const store = new WorkflowMemoryStore(root, {
    now: () => new Date(1_700_000_000_000 + tick++ * 1_000),
  });
  await store.remember('fix bug', ['read', 'edit']);
  await store.remember('  fix bug ', [' read ', 'edit']);
  await store.remember('fix bug', ['edit', 'read']);
  const entries = await store.recall('fix bug');
  assert.equal(entries.length, 2, '同任务同步骤去重，步骤顺序不同不算重复');
});

test('recall：按词重叠打分（大小写归一），按分数与时间排序，limit 钳制到 1..5', async () => {
  const root = await tempRoot();
  let tick = 0;
  const store = new WorkflowMemoryStore(root, {
    now: () => new Date(1_700_000_000_000 + tick++ * 1_000),
  });
  await store.remember('fix login bug', ['a']);
  await store.remember('fix login session bug', ['b']);
  await store.remember('unrelated task', ['c']);

  const hits = await store.recall('FIX login');
  assert.equal(hits.length, 2);
  assert.equal(hits[0]?.steps[0], 'a', '重叠分数最高者优先');

  // limit=0 ⇒ 至少 1；limit=100 ⇒ 至多 5（当前命中 2 条）。
  assert.equal((await store.recall('fix', 0)).length, 1);
  assert.equal((await store.recall('fix', 100)).length, 2);
});

test('recall：同分时按 at 倒序（后记录者在前）', async () => {
  const root = await tempRoot();
  const stamps = ['2026-01-01T00:00:01.000Z', '2026-01-01T00:00:02.000Z'];
  let index = 0;
  const store = new WorkflowMemoryStore(root, {
    path: join(root, 'wf.jsonl'),
    now: () => new Date(stamps[index++] ?? stamps[0]!),
  });
  await store.remember('same words', ['a']);
  await store.remember('same words', ['b']);
  const hits = await store.recall('same words');
  assert.deepEqual(
    hits.map((entry) => entry.steps[0]),
    ['b', 'a'],
  );
});

test('recall：纯英文查询无词元 ⇒ 空数组；CJK 2-gram 让倒序表达也能命中', async () => {
  const root = await tempRoot();
  const store = new WorkflowMemoryStore(root);
  await store.remember('修复登录', ['shell']);
  assert.deepEqual(await store.recall('!!!'), []);
  const hits = await store.recall('登录修复');
  assert.equal(hits.length, 1);
});

test('recall：条目任务无任何词元 ⇒ 重叠分为 0（不命中）', async () => {
  const root = await tempRoot();
  const store = new WorkflowMemoryStore(root);
  await store.remember('!!!', ['shell']);
  assert.deepEqual(await store.recall('fix'), []);
});

test('read：坏行 / 形状不符的行被跳过（id/task/steps/at 逐字段守卫）', async () => {
  const root = await tempRoot();
  const path = join(root, 'wf.jsonl');
  await writeFile(
    path,
    [
      'not json',
      'null',
      '[]',
      '{"id":1,"task":"t","steps":[],"at":"x"}',
      '{"id":"i","task":2,"steps":[],"at":"x"}',
      '{"id":"i","task":"t","steps":"no","at":"x"}',
      '{"id":"i","task":"t","steps":[1],"at":"x"}',
      '{"id":"i","task":"t","steps":[],"at":2}',
      '{"id":"i","task":"t","steps":[],"at":"x"}',
      '',
    ].join('\n'),
    'utf8',
  );
  const store = new WorkflowMemoryStore(root, { path });
  const hits = await store.recall('t');
  assert.equal(hits.length, 1);
  assert.equal(hits[0]?.id, 'i');
});

test('路径选项：显式 path 生效；有界上限保留最后 N 条', async () => {
  const root = await tempRoot();
  const path = join(root, 'custom', 'wf.jsonl');
  const store = new WorkflowMemoryStore(root, { path, maxEntries: 2 });
  await store.remember('task one', ['a']);
  await store.remember('task two', ['b']);
  await store.remember('task three', ['c']);
  const raw = await readFile(path, 'utf8');
  const lines = raw.trim().split('\n');
  assert.equal(lines.length, 2);
  const tasks = lines.map((line) => (JSON.parse(line) as { task: string }).task);
  assert.deepEqual(tasks, ['task two', 'task three']);
});
