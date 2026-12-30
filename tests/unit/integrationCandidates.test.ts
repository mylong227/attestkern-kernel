import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test } from 'vitest';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import { IntegrationCandidates } from '../../src/kernel/composition/integrationCandidates.ts';
import { SubagentHandoffJournal } from '../../src/kernel/subagent/subagentHandoffJournal.ts';
import { worktreeOps } from '../../src/kernel/subagent/worktreeOps.ts';
import { DelegatedSandbox } from '../../src/kernel/subagent/delegatedSandbox.ts';
import type { SubagentExecutionPorts } from '../../src/contracts/ports/subagent/subagentExecutionPorts.ts';
import type { SubagentResult } from '../../src/contracts/ports/subagent/subagentResult.ts';
import type { SubagentHandoff } from '../../src/contracts/ports/subagent/subagentHandoff.ts';

test('R41 读取父存储时分别核对交接状态、依赖、补丁身份和组合后的实际路径', async () => {
  const root = await mkdtemp(join(tmpdir(), 'integration-check-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const storage = new MemoryStorage();
  const candidates = new IntegrationCandidates(root, storage);
  const artifact = await worktreeOps.persistChanges(root, 'child', { files: ['a'], patch: 'patch', truncated: false });
  const record: SubagentHandoff = {
    schemaVersion: 1, taskId: 'child', parentSessionId: 'parent', policy: { source: 'local' },
    outcome: 'completed', persisted: true, release: 'released', isolation: [], tools: [],
    workspace: { id: 'w', kind: 'worktree', parentHead: 'commit', childHead: 'commit', parentRevision: 'r' },
    budget: { owner: 'parent', maxSteps: 1, observedAt: new Date().toISOString() },
    changes: { state: 'complete', paths: ['a'], patchPath: artifact.relativePath, bytes: artifact.bytes, digest: artifact.digest },
  };
  const save = (data: Partial<SubagentHandoff>) => storage.save('child', [{
    sessionId: 'child', type: 'effect', id: 'e', seq: 1, timestamp: new Date().toISOString(),
    payload: { kind: 'subagent-handoff', handoff: { ...record, ...data } },
  }]);
  const target = {
    allocation: { head: 'commit', digest: 'r', dirty: false, paths: [] as string[] },
    patch: Buffer.from('combined'), stage: () => ['a'],
  };
  const request = { tasks: [{ taskId: 'child' }], review: async () => assert.fail('must not review') };
  const stage = () => candidates.stage('parent', request, target);
  assert.equal(await candidates.read('parent', 'missing'), undefined);
  await assert.rejects(candidates.read('parent', '../bad'), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(candidates.read('parent', 'parent'), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(candidates.stage('parent', { ...request, tasks: [] }, target), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(worktreeOps.collectChanges(root, '--other'), { code: 'INVALID_ARGUMENT' });
  for (const broken of [
    { readOnlyReason: 'unbound' as const }, { release: 'pending' as const }, { persisted: false },
    { workspace: { ...record.workspace, childHead: 'moved' } }, { outcome: 'cancelled' as const },
    { changes: { ...record.changes, state: 'truncated' as const } },
    { changes: { ...record.changes, patchPath: 'other.patch' } }, { changes: { ...record.changes, bytes: 123 } },
  ]) {
    await save(broken);
    await assert.rejects(stage(), { code: 'CONFLICT' });
  }
  for (const paths of [[], ['../outside'], ['.git/config'], ['.attestkern/a'], ['x\\y'], ['']]) {
    await save({ changes: { ...record.changes, paths } });
    await assert.rejects(stage(), { code: 'INVALID_ARGUMENT' });
  }
  await save({});
  target.allocation.paths.push('a');
  await assert.rejects(stage(), /路径冲突/);
  target.allocation.paths.pop();
  await assert.rejects(candidates.stage('parent', request, { ...target, stage: () => ['b'] }), /实际路径/);
  await assert.rejects(candidates.stage('parent', { ...request, tasks: [...request.tasks, ...request.tasks] }, target),
    /重复或依赖/);
  const ready = await candidates.stage('parent', { ...request, additionalPaths: ['b', 'a'] }, target);
  assert.deepEqual(ready.paths, ['a']);
  assert.deepEqual(ready.coverage, ['a', 'b']);
});

test('R40 未结算费用和委派上限分别记录，任务编号重用不能替换已有轨迹', async () => {
  const storage = new MemoryStorage();
  const scope = new DelegatedSandbox({ name: 'read', check: async () => ({ allowed: true }) }, 'child');
  let reservedUsd: number | null = 2;
  const ports = {
    storage, turnTokenBudget: 100,
    parentBudget: () => ({ remainingUsd: 7, pendingUsage: [{ reservedUsd }] }),
  } as unknown as SubagentExecutionPorts;
  const journal = new SubagentHandoffJournal(ports, { task: 'work', parentSessionId: 'p', depth: 0 }, 3);
  journal.grant(['read_file', 'shell'], { authority: { scopes: ['read_file'] }, expiresAt: '2027-01-01T00:00:00Z' });
  const result: SubagentResult = { sessionId: 'c', ok: true, output: '', depth: 1, durationMs: 1, steps: 1, events: [] };
  const collect = () => journal.collect(result, { isolated: 'worktree' }, scope);
  const first = collect();
  assert.deepEqual(first.tools, ['read_file']);
  assert.equal(first.budget.pendingUsd, 2);
  assert.equal(first.budget.remainingUsd, 7);
  assert.equal(first.budget.tokenLimit, 100);
  assert.equal(first.readOnlyReason, 'unbound');
  assert.equal((await journal.save(result, first)).handoff?.persisted, true);
  reservedUsd = null;
  assert.equal(collect().budget.pendingUsd, null);
  assert.equal((await journal.save(result, collect())).handoff?.persisted, false);
  assert.equal((await journal.save({ ...result, sessionId: 'p' }, collect())).handoff?.persisted, false);
  assert.equal((await storage.load('p')).length, 0);
  const saved = await new IntegrationCandidates('root', storage).read('p', 'c');
  assert.equal(saved?.budget.pendingUsd, 2);
  assert.equal(saved?.expiresAt, '2027-01-01T00:00:00Z');
});
