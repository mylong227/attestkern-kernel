import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { AttestKernel, AdapterCombinationGuard } from '../../src/embed.ts';
import { AutoApproval, MemoryStorage, MockModel, PassthroughSandbox } from '../../src/index.ts';
import { PolicySnapshotBuilder } from '../../src/governance.ts';
import { AatExporter, type AuditEventPayload } from '../../src/receipts.ts';
import { metadata, policy } from '../fixtures/organizationPolicy.ts';

const roots: string[] = [];
const workspace = async () => {
  const root = await mkdtemp(join(tmpdir(), 'organization-policy-'));
  roots.push(root);
  return root;
};
afterEach(async () => {
  vi.useRealTimers();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

const host = (root: string, storage: MemoryStorage, version: string) => AttestKernel.create({
  workspaceRoot: root, storage, workbench: false, receipts: false, approvals: new AutoApproval(),
  sandbox: new PassthroughSandbox(), riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
  model: new MockModel(), config: { authZenPolicy: policy(root, metadata(version)), auditRecords: true },
});

test('R39-1/3：相同内容不同发布版本，恢复后新决策与旧快照可分别复核', async () => {
  const root = await workspace();
  const storage = new MemoryStorage();
  const first = await host(root, storage, 'r1');
  const second = await host(root, storage, 'r2');
  try {
    const run = await first.runTask('执行一条命令并汇报');
    const resumed = await second.agent.resume(run.sessionId, '再执行一条命令并汇报');
    const records = resumed.events.filter(e => e.type === 'audit').map(e => (e.payload as AuditEventPayload).record);
    const snapshots = records.filter(r => r.kind === 'policy_snapshot').map(r => r.snapshot);
    assert.equal(snapshots.length, 2);
    assert.notEqual(snapshots[0]!.snapshotHash, snapshots[1]!.snapshotHash);
    assert.deepEqual(snapshots.map(s => PolicySnapshotBuilder.originOf(s)), [metadata('r1'), metadata('r2')]);
    assert.equal(JSON.stringify(records).includes('sensitive-field'), false);
    const decisions = records.filter(r => r.kind === 'decision');
    assert.ok(decisions.length > 0);
    assert.equal(decisions[0]!.policySnapshotHash, snapshots[0]!.snapshotHash);
    assert.equal(decisions.at(-1)!.policySnapshotHash, snapshots[1]!.snapshotHash);
    const approvals = records.filter(r => r.kind === 'approval');
    assert.equal(approvals.at(-1)!.policySnapshotHash, snapshots[1]!.snapshotHash);
    const exported = AatExporter.build(resumed.events);
    assert.ok(AatExporter.verify(exported.records).ok);
    assert.ok(JSON.stringify(exported.records).includes('"policy_origin"'));
    assert.throws(() => PolicySnapshotBuilder.originOf({ ...snapshots[0]!, origin: metadata('r2') }), { code: 'INVALID_ARGUMENT' });
    const local = await AttestKernel.create({ workspaceRoot: root, storage, workbench: false, receipts: false, model: new MockModel() });
    const foreign = await AttestKernel.create({
      workspaceRoot: root, storage, workbench: false, receipts: false, model: new MockModel(),
      config: { auditRecords: true, authZenPolicy: policy(root, { ...metadata(), id: 'other' }) },
    });
    try {
      await assert.rejects(local.agent.resume(run.sessionId, 'resume'), { code: 'PERMISSION_DENIED' });
      await assert.rejects(foreign.agent.resume(run.sessionId, 'resume'), { code: 'PERMISSION_DENIED' });
    } finally {
      await local.close();
      await foreign.close();
    }
  } finally {
    await first.close();
    await second.close();
  }
});

test('R39-3：挂起时的批准不能在不同发布版本恢复，拒绝仍可结束原请求', async () => {
  const root = await workspace();
  const storage = new MemoryStorage();
  let invoked = false;
  const approvals = { name: 'suspending', permitsEverything: false, decide: () => {
    invoked = true;
    return new Promise<never>(() => {});
  } };
  let calls = 0;
  const model = { name: 'suspended', generate: async () => ++calls === 1
    ? { toolCalls: [{ id: 'read-one', name: 'read_file', arguments: { path: 'one' } }] } : { text: 'done' } };
  const create = (version: string) => AttestKernel.create({
    workspaceRoot: root, storage, model, approvals, sandbox: new PassthroughSandbox(), workbench: false, receipts: false,
    config: { auditRecords: true, approvalSuspend: true, authZenPolicy: policy(root, metadata(version)) },
  });
  const first = await create('r1');
  const second = await create('r2');
  try {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const pending = first.runTask('read');
    await vi.waitFor(() => expect(invoked).toBe(true), { timeout: 5000 });
    await vi.advanceTimersByTimeAsync(300_001);
    const suspended = await pending;
    vi.useRealTimers();
    const { requestId, resumeToken } = suspended.pendingRequests![0]!;
    await assert.rejects(second.resumeSuspended(suspended.sessionId, [{ requestId, resumeToken, action: 'approve' }]),
      { code: 'RESUME_INVALID' });
    assert.equal(calls, 1);
    const denied = await second.resumeSuspended(suspended.sessionId, [{ requestId, resumeToken, action: 'deny' }]);
    assert.ok(!denied.interrupted);
  } finally {
    vi.useRealTimers();
    await first.close();
    await second.close();
  }
});
