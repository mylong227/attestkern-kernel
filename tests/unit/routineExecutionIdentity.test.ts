import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, vi } from 'vitest';
import { RoutineScheduler } from '../../src/kernel/automation/routineScheduler.ts';
import { RoutineClaim } from '../../src/kernel/automation/routineScheduler/routineClaim.ts';
import { RoutineDispatch } from '../../src/kernel/automation/routineScheduler/routineDispatch.ts';
import type { Routine } from '../../src/contracts/ports/schedule/routine.ts';

const task: Routine = { name: 'v', prompt: 'v1', modelAdapter: 'mock', schedule: { kind: 'interval', minutes: 1 } };
const setup = () => {
  const dir = mkdtempSync(join(tmpdir(), 'routine-execution-'));
  const path = join(dir, 'routines.json');
  const host = new RoutineScheduler(path, { concurrency: 2 });
  host.add(task);
  return { path, host, editor: new RoutineScheduler(path), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
};

test.each(['failed', 'completed'] as const)('旧定义 %s 后改写，重启的新定义不继承终态与执行时间', async outcome => {
  const { path, editor, cleanup } = setup();
  try {
    const first = new RoutineScheduler(path, { retry: { maxAttempts: 1, baseDelayMs: 1000, maxDelayMs: 1000 } });
    await first.tick(async () => {
      if (outcome === 'failed') throw new Error('terminal');
    });
    const previous = editor.list()[0]!;
    if (outcome === 'failed') assert.equal(previous.terminalFailure, 'terminal');
    else assert.ok(previous.lastRun);
    editor.add({ ...previous, prompt: 'v2' });
    const restarted = new RoutineScheduler(path);
    const current = restarted.list()[0]!;
    assert.notEqual(current.definitionId, previous.definitionId);
    assert.equal(current.lastRun, undefined);
    assert.equal(current.lastAttempt, undefined);
    assert.equal(current.lastFailure, undefined);
    assert.equal(current.terminalFailure, undefined);
    assert.equal(current.attemptCount, undefined);
    const runs: Routine[] = [];
    await restarted.tick(async row => { runs.push(row); });
    assert.deepEqual(runs.map(row => [row.prompt, row.attemptCount]), [['v2', 1]]);
    assert.ok(editor.list()[0]!.lastRun);
  } finally { cleanup(); }
});

test('重试期间拒绝新定义、人工成功及删除。相同定义保留原周期', async () => {
  const { host, editor, cleanup } = setup();
  try {
    await host.tick(async () => { throw new Error('retained'); });
    const before = host.list()[0]!;
    assert.throws(() => editor.add({ ...task, prompt: 'v2' }), { code: 'CONFLICT' });
    assert.throws(() => editor.markRun(task.name, Date.now()), { code: 'CONFLICT' });
    assert.throws(() => editor.remove(task.name), { code: 'CONFLICT' });
    editor.add(task);
    assert.deepEqual(host.list()[0], before);
  } finally { cleanup(); }
});

test.each(['v2', 'v1'] as const)('旧定义对账只结算原尝试，后续定义 %s 仍要真正运行', async prompt => {
  const { host, editor, cleanup } = setup();
  try {
    let oldKey: string | undefined;
    await host.tick(async item => {
      oldKey = item.idempotencyKey;
      editor.add({ ...task, prompt: 'v2' });
      if (prompt === 'v1') editor.add(task);
    });
    const row = editor.list()[0]!;
    assert.equal(row.prompt, prompt);
    assert.ok(row.reconcileRequired);
    assert.throws(() => editor.reconcile(task.name, { ok: true }), { code: 'CONFLICT' });
    assert.throws(() => editor.reconcile(task.name, { attemptId: 'other', ok: true }), { code: 'CONFLICT' });
    assert.throws(() => editor.add({ ...task, prompt: 'v3' }), { code: 'CONFLICT' });
    const resolved = { attemptId: row.attemptId!, ok: true };
    assert.ok(editor.reconcile(task.name, resolved));
    assert.ok(host.reconcile(task.name, resolved));
    assert.throws(() => host.reconcile(task.name, { ...resolved, ok: false, failure: 'different' }), { code: 'CONFLICT' });
    assert.equal(editor.list()[0]!.lastRun, undefined);
    assert.equal(host.runDue().length, 1);
    const runs: Routine[] = [];
    await host.tick(async item => { runs.push(item); });
    assert.equal(runs[0]?.attemptCount, 1);
    assert.notEqual(runs[0]?.idempotencyKey, oldKey);
    assert.ok(host.list()[0]?.lastRun);
    assert.ok(host.remove(task.name));
    host.add(task);
    assert.throws(() => host.reconcile(task.name, resolved), { code: 'CONFLICT' });
  } finally { cleanup(); }
});

test('运行时不能按名字写成功或删除，实际失败仍可见', async () => {
  const { host, editor, cleanup } = setup();
  try {
    const errors: string[] = [];
    await host.tick(async () => {
      try { editor.markRun(task.name, Date.now()); } catch (error) { errors.push(String(error)); }
      try { editor.remove(task.name); } catch (error) { errors.push(String(error)); }
      throw new Error('real failure');
    });
    assert.equal(errors.length, 2);
    assert.equal(host.list()[0]?.lastRun, undefined);
    assert.equal(host.list()[0]?.lastFailure, 'real failure');
  } finally { cleanup(); }
});

test('停止调度会中止活动调用并保留未知结果，迟到响应不会重发或覆盖', async () => {
  const { host, editor, cleanup } = setup();
  const pending = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<AbortSignal>();
  try {
    const running = host.tick(async (_row, signal) => { entered.resolve(signal); await pending.promise; });
    const signal = await entered.promise;
    const stop = host.stop();
    assert.equal(stop, host.stop());
    await stop;
    assert.ok(signal.aborted);
    const record = editor.list()[0]!;
    assert.ok(record.reconcileRequired);
    assert.equal(record.leaseUntil, undefined);
    assert.equal(record.lastRun, undefined);
    await running;
    pending.resolve();
    await host.tick(async () => { throw new Error('no rerun'); });
    assert.deepEqual(editor.list()[0], record);
    assert.throws(() => host.add({ ...task, name: 'different', attemptId: 'forged' }), { code: 'CONFLICT' });
    assert.throws(() => host.add({ ...task, name: 'different', idempotencyKey: 'stale' }), { code: 'CONFLICT' });
  } finally { pending.resolve(); cleanup(); }
});

test('获取同一窗口后尚未派发即停止，不消耗该任务的预算或误报成功', async () => {
  const { host, editor, cleanup } = setup();
  try {
    host.add({ ...task, name: 'waiting' });
    const calls: string[] = [];
    await host.tick(async row => {
      calls.push(row.name);
      host.stop();
    });
    assert.deepEqual(calls, [task.name]);
    const [, queued] = editor.list();
    assert.equal(queued?.leaseId, undefined);
    assert.equal(queued?.attemptId, undefined);
    assert.equal(queued?.lastAttempt, undefined);
    assert.equal(queued?.reconcileRequired, undefined);
    assert.equal(queued?.lastRun, undefined);
    assert.deepEqual(editor.runDue().map(row => row.name), ['waiting']);
  } finally { cleanup(); }
});

test('同一驱动的后续轮询可借用空闲槽位，另一驱动不接管慢任务', async () => {
  const { host, editor, cleanup } = setup();
  const entered = Promise.withResolvers<void>();
  const hold = Promise.withResolvers<void>();
  const calls: string[] = [];
  const run = async (row: Routine) => {
    calls.push(row.name);
    if (row.name === task.name) {
      entered.resolve();
      await hold.promise;
    }
  };
  const running = host.tick(run);
  try {
    await entered.promise;
    editor.add({ ...task, name: 'later' });
    await host.tick(run, 'different');
    await host.tick(async row => { calls.push('unexpected:' + row.name); });
    await Promise.all([host.tick(run), host.tick(run)]);
    await vi.waitFor(() => assert.ok(editor.list()[1]?.lastRun), { timeout: 5000 });
    assert.deepEqual(calls, [task.name, 'later']);
    assert.equal(editor.list()[0]?.lastRun, undefined);
  } finally { hold.resolve(); await running; cleanup(); }
});

test('已认领尚未派发时更新定义并停止，不得把撤销前的计数和旧时间放回新版本', async () => {
  const { host, editor, cleanup } = setup();
  try {
    host.add({ ...task, name: 'waiting', lastAttempt: 1, attemptCount: 2 });
    const calls: string[] = [];
    await host.tick(async row => {
      calls.push(row.name);
      const waiting = editor.list()[1]!;
      editor.add({ ...waiting, prompt: 'edited' });
      void host.stop();
    });
    assert.deepEqual(calls, [task.name]);
    const edited = editor.list()[1]!;
    assert.equal(edited.prompt, 'edited');
    assert.equal(edited.lastAttempt, undefined);
    assert.equal(edited.attemptCount, undefined);
    assert.equal(edited.occurrenceId, undefined);
    assert.equal(edited.idempotencyKey, undefined);
    assert.deepEqual(editor.runDue().map(row => row.name), ['waiting']);
  } finally { cleanup(); }
});

test('续租尚未返回时不重叠调用，停止后忽略重扫结果并等最后一次心跳结束', async () => {
  const entered = Promise.withResolvers<void>();
  const rescan = Promise.withResolvers<void>();
  const resumed = Promise.withResolvers<readonly Routine[]>();
  const heartbeat = Promise.withResolvers<ReadonlySet<RoutineClaim>>();
  const finish = Promise.withResolvers<void>();
  const leased = { ...task, definitionId: 'v1', leaseId: 'lease', attemptId: 'attempt', leaseUntil: Date.now() + 60_000 };
  const claim = new RoutineClaim(task, leased);
  const run = vi.fn(async () => { entered.resolve(); await finish.promise; });
  const renew = vi.fn(() => heartbeat.promise);
  const complete = vi.fn(async () => undefined);
  const acquire = vi.fn(async () => [claim]);
  const dispatch = new RoutineDispatch({ scope: 'daemon', run }, { concurrency: 2, leaseMs: 3000 }, {
    scan: async () => {
      if (!run.mock.calls.length) return [task];
      rescan.resolve();
      return resumed.promise;
    },
    load: async () => [leased], claim: acquire, renew, complete,
  });
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const started = dispatch.start();
  try {
    await entered.promise;
    dispatch.refresh('daemon', run);
    await rescan.promise;
    await vi.advanceTimersByTimeAsync(3000);
    assert.equal(renew.mock.calls.length, 1);
    const stopping = dispatch.stop();
    resumed.resolve([{ ...task, name: 'blocked-after-stop' }]);
    await vi.advanceTimersByTimeAsync(1000);
    assert.equal(complete.mock.calls.length, 0);
    heartbeat.resolve(new Set([claim]));
    await stopping;
    assert.equal(acquire.mock.calls.length, 1);
    assert.equal(run.mock.calls.length, 1);
    assert.equal(complete.mock.calls.length, 1);
    await vi.advanceTimersByTimeAsync(3000);
    assert.equal(renew.mock.calls.length, 1);
  } finally {
    resumed.resolve([]);
    heartbeat.resolve(new Set());
    finish.resolve();
    await dispatch.stop();
    await started;
    vi.useRealTimers();
  }
});

test('旧格式的未决租约跨定义更新后，只能核对旧尝试，不能推进新定义', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'routine-legacy-edit-'));
  try {
    const path = join(dir, 'legacy.json');
    writeFileSync(path, JSON.stringify({ routines: [{ ...task, leaseId: 'lease', leaseUntil: 1 }] }));
    const scheduler = new RoutineScheduler(path);
    scheduler.add({ ...task, modelAdapter: 'mock', prompt: 'replacement' });
    const run = vi.fn(async () => undefined);
    await scheduler.tick(run);
    assert.equal(run.mock.calls.length, 0);
    assert.ok(scheduler.reconcile(task.name, { ok: true, attemptId: 'lease' }));
    assert.equal(scheduler.list()[0]?.lastRun, undefined);
    await scheduler.tick(run);
    assert.equal(run.mock.calls.length, 1);
    assert.ok(scheduler.list()[0]?.lastRun);
  } finally { rmSync(dir, { force: true, recursive: true }); }
});

test('派发后续租时已经过期，旧任务被撤销且不覆盖未知状态', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'routine-lost-lease-'));
  const scheduler = new RoutineScheduler(join(dir, 'scheduler.json'), { leaseMs: 1000 });
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    scheduler.add(task);
    let revoked = false;
    await scheduler.tick(async (row, signal) => {
      vi.setSystemTime(row.leaseUntil! + 1);
      await vi.waitFor(() => assert.ok(signal.aborted), { timeout: 5000 });
      revoked = true;
    });
    assert.equal(revoked, true);
    const pending = scheduler.list()[0]!;
    assert.ok(pending.reconcileRequired);
    assert.equal(pending.lastRun, undefined);
    assert.equal(pending.nextAttemptAt, undefined);
  } finally { vi.useRealTimers(); rmSync(dir, { force: true, recursive: true }); }
});

test('慢任务未返回时快任务已提交，释放的槽位继续派发，等待中的任务不提前持租', async () => {
  const { host, editor, cleanup } = setup();
  const hold = Promise.withResolvers<void>();
  const fast = Promise.withResolvers<void>();
  host.add({ ...task, name: 'fast' });
  host.add({ ...task, name: 'withdrawn' });
  host.add({ ...task, name: 'next' });
  let waiting: string | undefined;
  const running = host.tick(async item => {
    if (item.name === task.name) {
      waiting = editor.list()[2]?.leaseId;
      await hold.promise;
    } else if (item.name === 'fast') {
      editor.add({ ...task, name: 'withdrawn', enabled: false });
    } else if (item.name === 'next') fast.resolve();
  });
  try {
    let continued = false;
    void fast.promise.then(() => { continued = true; });
    await vi.waitFor(() => assert.ok(continued), { timeout: 5000 });
    assert.equal(editor.list()[2]?.lastAttempt, undefined);
    assert.equal(waiting, undefined);
    assert.ok(editor.list()[1]?.lastRun);
    assert.equal(editor.list()[0]?.lastRun, undefined);
  } finally { hold.resolve(); await running; cleanup(); }
});
