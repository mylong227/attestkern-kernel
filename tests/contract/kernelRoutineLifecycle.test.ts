import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test, onTestFinished } from 'vitest';
import { AttestKernel, MemoryStorage, MockModel, PolicySandbox, DenyApproval } from '../../src/index.ts';

test('SDK 显式接入调度，关闭停止接收，重启只能按原尝试核对', async () => {
  const root = await mkdtemp(join(tmpdir(), 'host-routines-'));
  const path = join(root, 'routines.json');
  const open = () => AttestKernel.create({
    workspaceRoot: root, model: new MockModel(), storage: new MemoryStorage(), approvals: new DenyApproval(),
    sandbox: new PolicySandbox({ workspaceRoot: root }), workbench: false, telemetry: false, receipts: false,
  });
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const kernel = await open();
  onTestFinished(() => kernel.close());
  await assert.rejects(kernel.openRoutines(' '), { code: 'INVALID_ARGUMENT' });
  const scheduler = await kernel.openRoutines(path, { concurrency: 1 });
  await assert.rejects(kernel.openRoutines(path), { code: 'CONFLICT' });
  assert.deepEqual(scheduler.list(), []);
  scheduler.add({ name: 'job', prompt: 'one', modelAdapter: 'mock', schedule: { kind: 'interval', minutes: 1 } });
  const began = Promise.withResolvers<string>();
  const run = async (item: { attemptId?: string | undefined }, signal: AbortSignal) => {
    began.resolve(item.attemptId!);
    await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
  };
  scheduler.start(run, 60_000);
  const tick = scheduler.tick(run);
  const id = await began.promise;
  assert.ok(id);
  await kernel.close();
  await tick;
  assert.equal(kernel.shutdownReport().steps.routines, 'complete');
  await scheduler.stop();
  assert.throws(() => scheduler.start(run), { code: 'NOT_READY' });
  await assert.rejects(scheduler.tick(run), { code: 'NOT_READY' });
  const restarted = await open();
  onTestFinished(() => restarted.close());
  const next = await restarted.openRoutines(path);
  const [previous] = next.list();
  assert.equal(previous?.attemptId, id);
  assert.ok(previous?.reconcileRequired);
  const verdict = { ok: true, attemptId: id };
  assert.equal(next.reconcile('job', verdict), true);
  assert.equal(next.reconcile('job', verdict), true);
  assert.ok(next.list()[0]?.lastRun);
  assert.equal(next.remove('job'), true);
  assert.deepEqual(next.list(), []);
}, 20_000);
