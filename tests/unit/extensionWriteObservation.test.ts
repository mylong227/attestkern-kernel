import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { TurnDiffHooks } from '../../src/kernel/adapters/diff/turnDiffHooks.ts';
import { TurnDiffTracker } from '../../src/kernel/core/turnDiffTracker.ts';

const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const setUp = async () => {
  const root = await mkdtemp(join(tmpdir(), 'extension-observation-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const tracker = new TurnDiffTracker();
  const context = { sessionId: 'one', toolName: 'read_file', target: 'a', args: { path: 'a' } };
  return { tracker, context, root };
};

test('替换整套工具后，同名只读工具必须有宿主观测，失效不会蔓延到新回合', async () => {
  const { tracker, context, root } = await setUp();
  const hooks = new TurnDiffHooks(tracker, root, { names: 'all', begin: undefined }).hooks();
  await hooks.pre?.(context);
  assert.equal(tracker.isValid('one'), false);
  tracker.noteBackup('one', 'a', digest('before'));
  assert.equal(tracker.matchesCurrent('one', 'a', null), false);
  assert.equal(tracker.matchesDigest('one', 'a', null), false);
  assert.equal(tracker.changes('one'), undefined);
  tracker.reset('one');
  const builtins = new TurnDiffHooks(tracker, root).hooks();
  await builtins.pre?.(context);
  await builtins.post?.(context, { callId: 'c', ok: true });
  assert.equal(tracker.isValid('one'), true);
  assert.deepEqual(tracker.changes('one'), []);
});

test('独立观测完整的扩展可新增再删除文件，另一个候选只读时不进补丁', async () => {
  const { tracker, context, root } = await setUp();
  const file = join(root, 'a');
  await writeFile(join(root, 'other'), 'no change');
  const id = digest('');
  const writes = [
    { path: 'a', before: null, after: id },
    { path: 'a', before: id, after: null },
  ];
  const hooks = new TurnDiffHooks(tracker, root, {
    names: 'all', begin: () => ({ candidates: ['a', 'other'], observed: () => [writes.shift()!] }),
  }).hooks();
  await hooks.pre?.(context);
  await writeFile(file, '');
  await hooks.post?.(context, { callId: 'c', ok: true, writtenPaths: ['a'] });
  assert.deepEqual(tracker.changedPaths('one'), ['a']);
  assert.equal(tracker.matchesDigest('one', 'a', id), true);
  assert.match(tracker.getUnifiedDiff('one')!, /\/dev\/null/);
  await hooks.pre?.(context);
  await unlink(file);
  await hooks.post?.(context, { callId: 'd', ok: true, writtenPaths: ['a'] });
  assert.equal(tracker.isValid('one'), true);
  assert.deepEqual(tracker.changedPaths('one'), []);
  tracker.reset('one');
  tracker.recordBaseline('one', 'a', '');
  tracker.noteWrite('one', 'a', null);
  assert.match(tracker.getUnifiedDiff('one')!, /\+\+\+ \/dev\/null/);
});

test('无效候选、缺失证据、重复范围、改前摘要不符和工具声明不实均阻断', async () => {
  const { tracker, context, root } = await setUp();
  const change = { path: 'a', before: null, after: digest('new') };
  for (const row of [
    { candidates: ['.', 'a'] }, { candidates: ['a', './a'] },
    { candidates: Array.from({ length: 129 }, (_, i) => String(i)) },
    { observed: () => undefined }, { observed: () => [change, change] },
    { observed: () => [{ ...change, path: 'outsider' }] },
    { observed: () => [{ ...change, before: digest('replaced') }] },
    { observed: () => [] }, { observed: () => [change], writtenPaths: ['unrelated'] },
    { observed: () => [change], writtenPaths: ['a', 'a'] },
    { observed: () => [change], writtenPaths: [] },
    { observed: () => [{ ...change, path: null as unknown as string }] },
  ]) {
    tracker.reset('one');
    const hooks = new TurnDiffHooks(tracker, root, { names: ['read_file'], begin: () => ({
      candidates: row.candidates ?? ['a'], observed: row.observed ?? (() => [change]),
    }) }).hooks();
    await hooks.pre?.(context);
    await writeFile(join(root, 'a'), 'new');
    await hooks.post?.(context, { callId: 'c', ok: true, ...(row.writtenPaths && { writtenPaths: row.writtenPaths }) });
    assert.equal(tracker.isValid('one'), false, JSON.stringify(row));
    assert.equal(tracker.isValid('other'), true);
    assert.deepEqual(tracker.changes('other'), []);
    await unlink(join(root, 'a'));
  }
});

test('工具返回的写前备份与宿主观测矛盾时保留未知状态', async () => {
  const { tracker, context, root } = await setUp();
  const before = digest('old');
  const after = digest('new');
  const change = { path: 'a', before, after };
  for (const entry of [{ ...change, backupDigest: after }, { ...change, before: after }, { ...change, after: before }]) {
    tracker.reset('one');
    await writeFile(join(root, 'a'), 'old');
    const hooks = new TurnDiffHooks(tracker, root, {
      names: 'all', begin: () => ({ candidates: ['a'], observed: () => [change] }),
    }).hooks();
    await hooks.pre?.(context);
    await writeFile(join(root, 'a'), 'new');
    await hooks.post?.(context, { callId: 'c', ok: true, writeEvidence: [entry] });
    assert.equal(tracker.isValid('one'), false);
  }
});
