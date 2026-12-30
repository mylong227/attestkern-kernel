import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { AttestError, ErrorCode } from '../../src/contracts/errors/attestError.ts';
import { CronExpression } from '../../src/kernel/automation/cronExpression.ts';
import { RoutineScheduler } from '../../src/kernel/automation/routineScheduler.ts';
import { RoutineStore } from '../../src/kernel/automation/routineStore.ts';
import type { Routine } from '../../src/contracts/ports/schedule/routine.ts';
import { builtinDefaults } from '../../src/kernel/util/builtinDefaults.ts';
import { FileLock } from '../../src/kernel/util/concurrency/fileLock.ts';

// 保留真实的认领与落盘，只在任务已执行后让下一次提交失败。
const tickWithFailedCompletion = async (scheduler: RoutineScheduler, effect?: () => void): Promise<void> => {
  const save = vi.spyOn(RoutineStore.prototype, 'saveAsync');
  const run = vi.fn(async () => {
    effect?.();
    save.mockRejectedValueOnce(new Error('disk write failed'));
  });
  try {
    await scheduler.tick(run);
    assert.equal(run.mock.calls.length, 1);
    assert.equal(save.mock.calls.length, 2);
    assert.equal(typeof scheduler.list()[0]?.leaseId, 'string');
  } finally {
    save.mockRestore();
  }
};

test('RoutineScheduler：interval 到期、跨 scope 隔离与持久化', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-routine-'));
  try {
    const store = join(root, 'routines.json');
    const scheduler = new RoutineScheduler(store);
    scheduler.add({
      name: 'daemon-job',
      prompt: 'daemon',
      modelAdapter: 'mock',
      schedule: { kind: 'interval', minutes: 5 },
      scope: 'daemon',
    });
    scheduler.add({
      name: 'server-job',
      prompt: 'server',
      modelAdapter: 'mock',
      schedule: { kind: 'interval', minutes: 5 },
      scope: 'server',
    });
    scheduler.add({
      name: 'default-job',
      prompt: 'default',
      modelAdapter: 'mock',
      schedule: { kind: 'interval', minutes: 5 },
    });
    scheduler.add({
      name: 'default-job-2',
      prompt: 'default-2',
      modelAdapter: 'mock',
      schedule: { kind: 'interval', minutes: 5 },
    });
    assert.equal(scheduler.runDue(1_000_000).length, 3);
    scheduler.markRun('default-job', 1_000_000);
    scheduler.markRun('default-job', 1_000_000);
    assert.equal(scheduler.runDue(1_030_000).length, 2);
    assert.equal(scheduler.remove('default-job'), true);
    assert.throws(() =>
      scheduler.add({
        name: 'default-job-2',
        prompt: 'conflict-default',
        modelAdapter: 'mock',
        schedule: { kind: 'interval', minutes: 5 },
        scope: 'server',
      }),
    );
    assert.equal(scheduler.remove('default-job-2'), true);
    assert.throws(() =>
      scheduler.add({
        name: 'daemon-job',
        prompt: 'conflict-default',
        modelAdapter: 'mock',
        schedule: { kind: 'interval', minutes: 5 },
        scope: 'server',
      }),
    );
    assert.equal(scheduler.runDue(1_000_000, 'daemon').length, 1);
    assert.equal(scheduler.runDue(1_000_000, 'server').length, 1);
    scheduler.markRun('server-job', 1_000_000, 'server');
    assert.equal(scheduler.runDue(1_100_000, 'server').length, 0);
    assert.equal(scheduler.runDue(1_600_000, 'server').length, 1);
    // 重复安装同一定义保留执行时间。更换 prompt 则是未执行过的新定义。
    scheduler.add(scheduler.list().find(item => item.name === 'server-job')!);
    assert.equal(scheduler.list().find((item) => item.name === 'server-job')?.lastRun, 1_000_000);
    scheduler.add({
      name: 'server-job',
      prompt: 'updated',
      modelAdapter: 'mock',
      schedule: { kind: 'interval', minutes: 5 },
      scope: 'server',
    });
    assert.equal(scheduler.list().find((item) => item.name === 'server-job')?.lastRun, undefined);
    assert.equal(scheduler.runDue(1_100_000, 'server').length, 1);
    assert.match(readFileSync(store, 'utf8'), /server-job/u);
    assert.throws(() =>
      scheduler.add({
        name: 'server-job',
        prompt: 'conflict',
        modelAdapter: 'mock',
        schedule: { kind: 'interval', minutes: 5 },
        scope: 'daemon',
      }),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test.each(['disabled', 'edited', 'reenabled'] as const)('排队期间变更配置使旧认领失效，不消耗尝试次数：%s', async mode => {
  const root = mkdtempSync(join(tmpdir(), 'routine-queued-'));
  try {
    const path = join(root, 'routines.json');
    const scheduler = new RoutineScheduler(path, { concurrency: 1 });
    const editor = new RoutineScheduler(path);
    const task: Routine = { name: 'waiting', prompt: 'old', modelAdapter: 'mock', schedule: { kind: 'interval', minutes: 1 } };
    scheduler.add({ ...task, name: 'first' });
    scheduler.add(task);
    const calls: string[] = [];
    await scheduler.tick(async routine => {
      calls.push(routine.name);
      if (routine.name !== 'first') return;
      if (mode === 'edited') editor.add({ ...task, prompt: 'new' });
      else editor.add({ ...task, enabled: false });
      if (mode === 'reenabled') editor.add(task);
    });
    assert.deepEqual(calls, ['first']);
    const [first, queued] = editor.list();
    assert.ok(first?.lastRun);
    assert.equal(queued?.lastRun, undefined);
    assert.equal(queued?.lastAttempt, undefined);
    assert.equal(queued?.attemptCount, undefined);
    assert.equal(queued?.reconcileRequired, undefined);
    assert.equal(queued?.leaseId, undefined);
    if (mode === 'disabled') {
      assert.equal(queued?.enabled, false);
      assert.deepEqual(editor.runDue(), []);
      editor.add(task);
    }
    await editor.tick(async routine => { calls.push(routine.prompt); });
    assert.deepEqual(calls, ['first', mode === 'edited' ? 'new' : 'old']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test.each(['disabled', 'edited', 'reenabled'] as const)('派发后变更配置保留原尝试对账，不能把旧结果写给新任务：%s', async mode => {
  const root = mkdtempSync(join(tmpdir(), 'routine-inflight-'));
  try {
    const path = join(root, 'routines.json');
    const scheduler = new RoutineScheduler(path);
    const editor = new RoutineScheduler(path);
    const task: Routine = { name: 'active', prompt: 'old', modelAdapter: 'mock', schedule: { kind: 'interval', minutes: 1 } };
    scheduler.add(task);
    let attempt: string | undefined;
    await scheduler.tick(async routine => {
      attempt = routine.attemptId;
      if (mode === 'edited') editor.add({ ...task, schedule: { kind: 'interval', minutes: 5 } });
      else editor.add({ ...task, enabled: false });
      if (mode === 'reenabled') editor.add(task);
    });
    const [pending] = scheduler.list();
    assert.ok(attempt);
    assert.equal(pending?.attemptId, attempt);
    assert.ok(pending?.reconcileRequired?.includes(attempt));
    assert.equal(pending?.lastRun, undefined);
    assert.equal(pending?.leaseId, undefined);
    assert.equal(pending?.enabled, mode === 'disabled' ? false : undefined);
    assert.deepEqual(scheduler.runDue(), []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('旧写入者改参却保留租约时，派发和结算仍核对配置', async () => {
  const root = mkdtempSync(join(tmpdir(), 'routine-revision-'));
  try {
    const path = join(root, 'routines.json');
    const scheduler = new RoutineScheduler(path, { concurrency: 1 });
    for (const name of ['active', 'waiting']) {
      scheduler.add({ name, prompt: 'old', modelAdapter: 'mock', schedule: { kind: 'interval', minutes: 1 } });
    }
    const calls: string[] = [];
    await scheduler.tick(async routine => {
      calls.push(routine.name);
      const routines = scheduler.list().map(item => ({ ...item, prompt: 'new' }));
      writeFileSync(path, JSON.stringify({ routines }));
    });
    assert.deepEqual(calls, ['active']);
    const [active, waiting] = scheduler.list();
    assert.equal(active?.lastRun, undefined);
    assert.ok(active?.reconcileRequired);
    assert.equal(waiting?.leaseId, undefined);
    assert.equal(waiting?.lastAttempt, undefined);
    await scheduler.tick(async routine => { calls.push(routine.name, routine.prompt); });
    assert.deepEqual(calls, ['active', 'waiting', 'new']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('租约到期后不提交任务结果，也不派发仍在排队的任务', async () => {
  const root = mkdtempSync(join(tmpdir(), 'lease-expiry-'));
  const store = join(root, 'routines.json');
  const scheduler = new RoutineScheduler(store, { leaseMs: 1_000, concurrency: 1 });
  // 排队项已不提前认领。保留旧版批量认领后进程中断、排队租约过期的恢复场景。
  const first = { name: 'first', prompt: 'inert', modelAdapter: 'mock', schedule: { kind: 'interval', minutes: 1 } };
  writeFileSync(store, JSON.stringify({ routines: [first, { ...first, name: 'waiting', leaseId: 'old', leaseUntil: 1 }] }));
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    const calls: string[] = [];
    await scheduler.tick(async routine => {
      calls.push(routine.name);
      vi.setSystemTime(routine.leaseUntil! + 1);
    });
    assert.deepEqual(calls, ['first']);
    for (const item of scheduler.list()) {
      assert.equal(item.lastRun, undefined);
      assert.ok(item.reconcileRequired);
    }
  } finally {
    vi.useRealTimers();
    rmSync(root, { recursive: true, force: true });
  }
});

test('RoutineScheduler：cron 使用显式时区且非法时区不触发', () => {
  assert.equal(
    RoutineScheduler.matchesCron('0 9 * * *', new Date('2026-12-14T09:00:00.000Z'), 'UTC'),
    true,
  );
  assert.equal(
    RoutineScheduler.matchesCron('0 9 * * *', new Date('2026-12-14T01:00:00.000Z'), 'Asia/Shanghai'),
    true,
  );
  assert.equal(
    RoutineScheduler.matchesCron('0 9 * * *', new Date('2026-12-14T09:00:00.000Z'), 'Asia/Shanghai'),
    false,
  );
  assert.equal(
    RoutineScheduler.matchesCron('0 9 * * *', new Date('2026-12-14T01:00:00.000Z'), 'Invalid/Zone'),
    false,
  );
  // 步长为 1 的写法必须与字面星号同走通配分支，否则 DOM/DOW 的 OR 判定会放大窗口。
  const mondayNine = new Date('2026-12-14T09:00:00.000Z');
  assert.equal(
    RoutineScheduler.matchesCron('0 9 */1 * 5', mondayNine, 'UTC'),
    RoutineScheduler.matchesCron('0 9 * * 5', mondayNine, 'UTC'),
  );
});

test('RoutineScheduler：损坏存储隔离且不覆盖原内容', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-routine-corrupt-'));
  try {
    const store = join(root, 'routines.json');
    const scheduler = new RoutineScheduler(store);
    scheduler.add({
      name: 'job',
      prompt: 'run',
      modelAdapter: 'mock',
      schedule: { kind: 'interval', minutes: 1 },
    });
    const broken = readFileSync(store, 'utf8').slice(0, -3);
    assert.notEqual(broken, '');
    writeFileSync(store, broken);
    const sibling = 'routines.json.corrupt-123456';
    mkdirSync(join(root, sibling));
    const before = new Set(readdirSync(root));
    assert.throws(() => scheduler.list(), (error: unknown) => {
      assert.ok(error instanceof AttestError);
      assert.equal(error.code, ErrorCode.STORAGE_CORRUPT);
      const isolated = readdirSync(root).filter(name => !before.has(name));
      assert.equal(isolated.length, 1);
      assert.match(isolated[0]!, /^routines\.json\.corrupt-/u);
      const path = join(root, isolated[0]!);
      assert.ok(error.message.includes(`isolated at ${path}: SyntaxError`));
      assert.equal(readFileSync(path, 'utf8'), broken);
      return true;
    });
    assert.equal(existsSync(store), false);
    assert.ok(existsSync(join(root, sibling)));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RoutineScheduler：cron 端口、到期筛选、删除与标记边界', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-routine-branches-'));
  try {
    const store = join(root, 'routines.json');
    const calls: string[] = [];
    const scheduler = new RoutineScheduler(store, {
      timezone: 'UTC',
      cron: {
        validate: () => ({ ok: true, normalized: '* * * * *' }),
        nextRunAt: (expression, afterMs) => {
          calls.push(expression + ':' + String(afterMs));
          return expression === 'never'
            ? { ok: true, atMs: null, timezone: 'UTC' }
            : expression === 'invalid'
              ? { ok: false, reason: 'bad' }
              : { ok: true, atMs: afterMs + 1, timezone: 'UTC' };
        },
      },
    });
    assert.equal(scheduler.timezoneAware(), true);
    scheduler.add({
      name: 'cron-due',
      prompt: 'run',
      modelAdapter: 'mock',
      schedule: { kind: 'cron', expr: '* * * * *' },
      scope: 'server',
    });
    scheduler.add({
      name: 'disabled',
      prompt: 'skip',
      modelAdapter: 'mock',
      schedule: { kind: 'interval', minutes: 1 },
      enabled: false,
      scope: 'server',
    });
    assert.equal(scheduler.runDue(2_000_000, 'server').length, 1);
    assert.equal(scheduler.remove('missing', 'server'), false);
    assert.equal(scheduler.remove('cron-due', 'server'), true);
    scheduler.markRun('missing', 1_000);
    assert.equal(calls.length, 1);
    await scheduler.tick(async (routine) => {
      calls.push('run:' + routine.name);
    }, 'server');
    scheduler.start(async () => undefined, 60_000, 'server');
    scheduler.stop();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RoutineScheduler：无目标文件、坏条目隔离与 tick 错误吞并', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-routine-invalid-'));
  try {
    const store = join(root, 'routines.json');
    const scheduler = new RoutineScheduler(store);
    assert.deepEqual(scheduler.list(), []);
    writeFileSync(
      store,
      JSON.stringify({
        routines: [
          {
            name: 'valid',
            prompt: 'run',
            modelAdapter: 'mock',
            schedule: { kind: 'interval', minutes: 1 },
          },
          { name: '', prompt: 'bad', modelAdapter: 'mock', schedule: { kind: 'interval', minutes: 1 } },
          { name: 'bad-kind', prompt: 'bad', modelAdapter: 'mock', schedule: { kind: 'unknown' } },
          { name: 'bad-cron', prompt: 'bad', modelAdapter: 'mock', schedule: { kind: 'cron', expr: '' } },
        ],
      }),
      'utf8',
    );
    assert.throws(() => scheduler.list());
    writeFileSync(
      store,
      JSON.stringify({
        routines: [
          { name: '', prompt: 'bad', modelAdapter: 'mock', schedule: { kind: 'interval', minutes: 1 } },
        ],
      }),
      'utf8',
    );
    assert.throws(() => scheduler.list());
    writeFileSync(store, '{broken', 'utf8');
    await scheduler.tick(async () => undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RoutineScheduler：cron 字段展开与非法表达式边界', () => {
  assert.deepEqual([...RoutineScheduler.expandField('*/15', 0, 59)], [0, 15, 30, 45]);
  assert.deepEqual([...RoutineScheduler.expandField('1-3', 0, 6)], [1, 2, 3]);
  assert.deepEqual([...RoutineScheduler.expandField('bad', 0, 6)], []);
  assert.deepEqual([...RoutineScheduler.expandField('*/0', 0, 2)], []);
  assert.deepEqual([...RoutineScheduler.expandField('5/15', 0, 59)], [5, 20, 35, 50]);
  assert.deepEqual([...RoutineScheduler.expandField('1,4', 0, 6)], [1, 4]);
  assert.deepEqual([...RoutineScheduler.expandField('9-12', 0, 6)], []);
  assert.deepEqual([...RoutineScheduler.expandField('-2', 0, 6)], []);
  assert.equal(
    RoutineScheduler.matchesCron('0 9 1 * 1', new Date('2026-12-14T09:00:00.000Z'), 'UTC'),
    true,
  );
  assert.equal(
    RoutineScheduler.matchesCron('0 9 * * 1', new Date('2026-12-14T09:00:00.000Z'), 'UTC'),
    true,
  );
  assert.equal(
    RoutineScheduler.matchesCron('0 9 * * 2', new Date('2026-12-14T09:00:00.000Z'), 'UTC'),
    false,
  );
  assert.equal(
    RoutineScheduler.matchesCron('0 9 1 * *', new Date('2026-12-14T09:00:00.000Z'), 'UTC'),
    false,
  );
  assert.equal(RoutineScheduler.matchesCron('* * *', new Date(), 'UTC'), false);
  assert.equal(
    RoutineScheduler.matchesCron('0 9 * * 7', new Date('2026-12-20T09:00:00.000Z'), 'UTC'),
    true,
  );
});

test('CronExpression：缓存、严格字段边界与非法日期', () => {
  const first = CronExpression.parse('*/5 * * * *');
  assert.equal(CronExpression.parse('*/5 * * * *'), first);
  assert.equal(CronExpression.expandField('*', 1, 0), undefined);
  assert.equal(CronExpression.expandField('*', 0.5, 2), undefined);
  assert.equal(CronExpression.expandField('1,,2', 0, 2), undefined);
  assert.equal(CronExpression.expandField('*/2/3', 0, 2), undefined);
  assert.equal(CronExpression.expandField('1--2', 0, 2), undefined);
  assert.equal(CronExpression.expandField('1-', 0, 2), undefined);
  assert.equal(first?.matches(new Date(Number.NaN), 'UTC'), false);
  assert.equal(
    RoutineScheduler.matchesCron('*/5 * * * *', new Date('2026-12-14T09:05:00.000Z'), 'UTC'),
    true,
  );
  for (let index = 0; index < 513; index += 1) {
    CronExpression.parse(`${String(index % 60)} ${String(Math.floor(index / 60) % 24)} * * *`);
  }
  const original = CronExpression.parse('*/5 * * * *');
  assert.ok(original !== undefined);
  assert.notEqual(original, first);
  assert.equal(original.matches(new Date('2026-12-14T00:05:00Z'), 'UTC'), true);
  const zones = Intl.supportedValuesOf('timeZone').slice(0, 65);
  for (const zone of zones) {
    assert.equal(original.matches(new Date('2026-12-14T00:00:00.000Z'), zone), true);
  }
  assert.equal(original.matches(new Date('2026-12-14T00:06:00Z'), 'UTC'), false);
});

test('RoutineScheduler：新增时严格拒绝非法 cron 并调用注入端口校验', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-routine-cron-validation-'));
  try {
    const fallbackStore = join(root, 'fallback.json');
    const fallback = new RoutineScheduler(fallbackStore);
    assert.throws(
      () => fallback.add({
        name: 'bad',
        prompt: 'run',
        modelAdapter: 'mock',
        schedule: { kind: 'cron', expr: '*/0 * * * *' },
      }),
      (error: unknown) => error instanceof AttestError && error.code === ErrorCode.INVALID_ARGUMENT,
    );
    assert.equal(existsSync(fallbackStore), false);

    const portStore = join(root, 'port.json');
    const port = new RoutineScheduler(portStore, {
      cron: {
        validate: () => ({ ok: false, reason: 'bad' }),
        nextRunAt: () => ({ ok: false, reason: 'bad' }),
      },
    });
    assert.throws(
      () => port.add({
        name: 'bad',
        prompt: 'run',
        modelAdapter: 'mock',
        schedule: { kind: 'cron', expr: '* * * * *' },
      }),
      (error: unknown) => error instanceof AttestError && error.code === ErrorCode.INVALID_ARGUMENT,
    );
    assert.equal(existsSync(portStore), false);

    const throwingStore = join(root, 'throwing.json');
    const throwing = new RoutineScheduler(throwingStore, {
      cron: {
        validate: () => { throw new Error('bad'); },
        nextRunAt: () => ({ ok: false, reason: 'bad' }),
      },
    });
    assert.throws(
      () => throwing.add({
        name: 'bad',
        prompt: 'run',
        modelAdapter: 'mock',
        schedule: { kind: 'cron', expr: '* * * * *' },
      }),
      (error: unknown) => error instanceof AttestError && error.code === ErrorCode.INVALID_ARGUMENT,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('旧版租约没有尝试次数时，过期先对账，失败仍按首次尝试调度', async () => {
  const root = mkdtempSync(join(tmpdir(), 'routine-legacy-'));
  try {
    const path = join(root, 'routines.json');
    const legacy = {
      name: 'legacy', prompt: 'run', modelAdapter: 'mock', schedule: { kind: 'interval', minutes: 1 },
      leaseId: 'old-lease', leaseUntil: 100,
    };
    writeFileSync(path, JSON.stringify({ routines: [legacy] }));
    const scheduler = new RoutineScheduler(path, { leaseMs: 1000 });
    const run = vi.fn(async () => undefined);
    await scheduler.tick(run);
    assert.equal(run.mock.calls.length, 0);
    assert.match(scheduler.list()[0]?.reconcileRequired ?? '', /old-lease/u);
    assert.ok(scheduler.reconcile('legacy', { attemptId: 'old-lease', ok: false, failure: 'temporary', at: 102 }));
    const retry = scheduler.list()[0]?.nextAttemptAt;
    assert.ok(retry !== undefined && retry > 102);
    // 模拟旧版写入者不保留 attemptCount。续租与收尾都要兼容这一记录。
    await scheduler.tick(async (claimed) => {
      writeFileSync(path, JSON.stringify({ routines: [{ ...claimed, attemptCount: undefined }] }));
      await vi.waitFor(() => {
        assert.ok((scheduler.list()[0]?.leaseUntil ?? 0) > (claimed.leaseUntil ?? 0));
      }, { timeout: 5000 });
      // JS 回调可以拒绝一个没有 message 的 Error，调度器仍须落下可读的失败摘要。
      return Promise.reject(Object.assign(new Error(), { message: undefined }));
    });
    const failed = scheduler.list()[0];
    assert.equal(failed?.lastFailure, 'unknown routine failure');
    assert.ok(failed.lastAttempt !== undefined);
    assert.ok(failed.nextAttemptAt !== undefined && failed.nextAttemptAt > failed.lastAttempt);
    assert.equal(failed.leaseId, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('到期快照已被其他调度器认领时不重复执行', async () => {
  const root = mkdtempSync(join(tmpdir(), 'routine-stale-'));
  try {
    const path = join(root, 'routines.json');
    const scheduler = new RoutineScheduler(path);
    scheduler.add({ name: 'only', prompt: 'run', modelAdapter: 'mock', schedule: { kind: 'interval', minutes: 10 } });
    const due = scheduler.runDue();
    assert.equal(due.length, 1);
    await new RoutineScheduler(path).tick(async () => undefined);
    const earlier = vi.spyOn(RoutineStore.prototype, 'loadAsync')
      .mockResolvedValueOnce({ routines: scheduler.list() })
      .mockResolvedValueOnce({ routines: due });
    const run = vi.fn(async () => undefined);
    try {
      await scheduler.tick(run);
      assert.equal(run.mock.calls.length, 0);
      assert.ok(scheduler.list()[0]?.lastRun);
    } finally {
      earlier.mockRestore();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RoutineScheduler：批量 tick 只做认领与提交两次落盘', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-routine-batch-'));
  try {
    const store = join(root, 'routines.json');
    const scheduler = new RoutineScheduler(store, { concurrency: 10 });
    for (let index = 0; index < 10; index += 1) {
      scheduler.add({
        name: `batch-${String(index)}`,
        prompt: 'run',
        modelAdapter: 'mock',
        schedule: { kind: 'interval', minutes: 1 },
      });
    }
    const save = vi.spyOn(RoutineStore.prototype, 'saveAsync');
    try {
      await scheduler.tick(async () => undefined);
      assert.equal(save.mock.calls.length, 2);
    } finally {
      save.mockRestore();
    }
    assert.equal(scheduler.list().every((routine) => typeof routine.lastRun === 'number'), true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RoutineScheduler：interval 最近执行、cron 无解/错误与 tick 单条失败', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-routine-more-'));
  try {
    const store = join(root, 'routines.json');
    let mode: 'ok' | 'never' | 'invalid' = 'ok';
    const scheduler = new RoutineScheduler(store, {
      timezone: 'UTC',
      cron: {
        validate: () => ({ ok: true, normalized: '* * * * *' }),
        nextRunAt: (_expression, afterMs) =>
          mode === 'never'
            ? { ok: true, atMs: null, timezone: 'UTC' }
            : mode === 'invalid'
              ? { ok: false, reason: 'bad' }
              : { ok: true, atMs: afterMs + 1, timezone: 'UTC' },
      },
    });
    scheduler.add({
      name: 'recent',
      prompt: 'skip',
      modelAdapter: 'mock',
      schedule: { kind: 'interval', minutes: 1 },
      lastRun: 1_000_000,
      scope: 'server',
    });
    assert.equal(scheduler.runDue(1_030_000, 'server').length, 0);
    assert.equal(scheduler.runDue(1_070_000, 'server').length, 1);
    scheduler.add({
      name: 'cron',
      prompt: 'run',
      modelAdapter: 'mock',
      schedule: { kind: 'cron', expr: '* * * * *' },
      scope: 'server',
    });
    scheduler.markRun('recent', 2_000_000, 'server');
    mode = 'never';
    assert.equal(scheduler.runDue(2_000_000, 'server').length, 0);
    mode = 'invalid';
    assert.equal(scheduler.runDue(2_000_000, 'server').length, 0);
    mode = 'ok';
    await scheduler.tick(async (routine) => {
      throw new Error(routine.name);
    }, 'server');
    assert.equal(scheduler.list().every((routine) => typeof routine.lastFailure === 'string'), true);
    const failed = scheduler.list();
    assert.equal(failed.length, 2);
    for (const routine of failed) {
      const retryAt = routine.nextAttemptAt ?? 0;
      assert.ok(retryAt > 0);
      assert.equal(
        scheduler.runDue(retryAt - 1, 'server').filter((entry) => entry.name === routine.name).length,
        0,
      );
      assert.equal(
        scheduler.runDue(retryAt, 'server').filter((entry) => entry.name === routine.name).length,
        1,
      );
    }
    assert.equal(new RoutineScheduler(store).timezoneAware(), false);
    scheduler.start(async () => undefined, 60_000, 'server');
    scheduler.start(async () => undefined, 60_000, 'server');
    scheduler.stop();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RoutineScheduler：存储顶层非数组与条目字段边界均隔离', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-routine-shape-'));
  try {
    const store = join(root, 'routines.json');
    writeFileSync(store, JSON.stringify({ routines: 'not-array' }));
    assert.throws(() => new RoutineScheduler(store).list());
    writeFileSync(
      store,
      JSON.stringify({
        routines: [
          { name: 'x', prompt: 'p', modelAdapter: 'mock', schedule: { kind: 'interval', minutes: 0 } },
          { name: 'x', prompt: 'p', modelAdapter: 'mock', schedule: { kind: 'cron', expr: 1 } },
          { name: 'x', prompt: 'p', modelAdapter: 'mock', schedule: null },
          { name: 'x', prompt: 'p', modelAdapter: 'mock', schedule: { kind: 'interval', minutes: 1 }, lastRun: 'x' },
          { name: 'x', prompt: 'p', modelAdapter: 'mock', schedule: { kind: 'interval', minutes: 1 }, scope: 1 },
          { prompt: 'p', modelAdapter: 'mock', schedule: { kind: 'interval', minutes: 1 } },
          { name: 'x', modelAdapter: 'mock', schedule: { kind: 'interval', minutes: 1 } },
          { name: 'x', prompt: 'p', schedule: { kind: 'interval', minutes: 1 } },
          { name: 'x', prompt: 'p', modelAdapter: 'mock' },
          { name: 'x', prompt: 'p', modelAdapter: 'mock', schedule: { kind: 'unknown' } },
          null,
          'not-an-object',
        ],
      }),
    );
    assert.throws(() => new RoutineScheduler(store).list());
    writeFileSync(
      store,
      JSON.stringify({
        routines: [
          { name: 'bad-cron', prompt: 'p', modelAdapter: 'mock', schedule: { kind: 'cron', expr: '*/0 * * * *' } },
        ],
      }),
    );
    assert.throws(() => new RoutineScheduler(store).list());
    writeFileSync(
      store,
      JSON.stringify({
        routines: [
          { name: 'negative', prompt: 'p', modelAdapter: 'mock', schedule: { kind: 'interval', minutes: 1 }, lastRun: -1 },
        ],
      }),
    );
    assert.throws(() => new RoutineScheduler(store).list());
    writeFileSync(
      store,
      JSON.stringify({
        routines: [
          { name: 'empty-model', prompt: 'p', modelAdapter: '', schedule: { kind: 'interval', minutes: 1 } },
        ],
      }),
    );
    assert.throws(() => new RoutineScheduler(store).list());
    writeFileSync(
      store,
      JSON.stringify({
        routines: [
          { name: 'same', prompt: 'p', modelAdapter: 'mock', schedule: { kind: 'interval', minutes: 1 } },
          { name: 'same', prompt: 'p', modelAdapter: 'mock', schedule: { kind: 'interval', minutes: 1 }, scope: 'server' },
        ],
      }),
    );
    assert.throws(() => new RoutineScheduler(store).list());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RoutineScheduler：tick 防重入、markRun 失败与空 store 跳过', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-routine-tick-'));
  try {
    const store = join(root, 'routines.json');
    const scheduler = new RoutineScheduler(store);
    scheduler.add({
      name: 'job',
      prompt: 'run',
      modelAdapter: 'mock',
      schedule: { kind: 'interval', minutes: 1 },
      scope: 'server',
    });
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const first = scheduler.tick(async () => {
      await gate;
    }, 'server');
    await scheduler.tick(async () => undefined, 'server');
    release?.();
    await first;

    const routine: Routine = {
      name: 'forced',
      prompt: 'run',
      modelAdapter: 'mock',
      schedule: { kind: 'interval', minutes: 1 },
      scope: 'server',
    };
    const failing = new (class extends RoutineScheduler {
      public override runDue(): Routine[] {
        writeFileSync(store, '{broken', 'utf8');
        return [routine];
      }
    })(store);
    await failing.tick(async () => undefined, 'server');

    const empty = new RoutineScheduler(join(root, 'empty.json'));
    await empty.tick(async () => undefined, 'server');

    const ghostRoutine: Routine = {
      name: 'ghost',
      prompt: 'run',
      modelAdapter: 'mock',
      schedule: { kind: 'interval', minutes: 1 },
      scope: 'server',
    };
    const ghost = new (class extends RoutineScheduler {
      public override runDue(): Routine[] {
        return [ghostRoutine];
      }
    })(join(root, 'ghost.json'));
    let ghostRuns = 0;
    await ghost.tick(async () => {
      ghostRuns += 1;
    }, 'server');
    assert.equal(ghostRuns, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RoutineScheduler：无 cron 端口回退字段匹配与 start tick 回调', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-routine-start-'));
  try {
    const store = join(root, 'routines.json');
    const scheduler = new RoutineScheduler(store, { timezone: 'UTC' });
    scheduler.add({
      name: 'fallback-cron',
      prompt: 'run',
      modelAdapter: 'mock',
      schedule: { kind: 'cron', expr: '0 9 * * *' },
      lastRun: Date.parse('2026-12-14T08:00:00.000Z'),
      scope: 'server',
    });
    assert.equal(scheduler.runDue(Date.parse('2026-12-14T09:00:00.000Z'), 'server').length, 1);
    const defaultTimezone = new RoutineScheduler(join(root, 'default-timezone.json'));
    defaultTimezone.add({
      name: 'default-timezone',
      prompt: 'run',
      modelAdapter: 'mock',
      schedule: { kind: 'cron', expr: '0 9 * * *' },
      lastRun: Date.parse('2026-12-14T08:00:00.000Z'),
      scope: 'server',
    });
    assert.equal(
      defaultTimezone.runDue(Date.parse('2026-12-14T09:00:00.000Z'), 'server').length,
      1,
    );
    scheduler.add({
      name: 'interval',
      prompt: 'run',
      modelAdapter: 'mock',
      schedule: { kind: 'interval', minutes: 1 },
      scope: 'server',
    });
    vi.useFakeTimers();
    const tick = vi.spyOn(scheduler, 'tick').mockResolvedValue(undefined);
    try {
      scheduler.start(async () => undefined, 5, 'server');
      await vi.advanceTimersByTimeAsync(5);
      assert.equal(tick.mock.calls.length, 1);
    } finally {
      scheduler.stop();
      scheduler.stop();
      tick.mockRestore();
      vi.useRealTimers();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RoutineScheduler：失败不提交 lastRun、下一轮仍可重试', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-routine-retry-'));
  try {
    const store = join(root, 'routines.json');
    const scheduler = new RoutineScheduler(store, {
      retry: { baseDelayMs: 1000, maxDelayMs: 1000, maxAttempts: 2 },
    });
    scheduler.add({
      name: 'retry',
      prompt: 'run',
      modelAdapter: 'mock',
      schedule: { kind: 'interval', minutes: 1 },
    });
    const startedAt = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(startedAt);
    try {
      await scheduler.tick(async () => {
        throw new Error('boom');
      });
      const failed = scheduler.list()[0];
      assert.equal(failed?.lastRun, undefined);
      assert.equal(failed?.lastFailure, 'boom');
      assert.equal(failed?.attemptCount, 1);
      assert.equal(failed?.nextAttemptAt, startedAt + 1000);
      assert.equal(scheduler.runDue(startedAt + 999).length, 0);
      now.mockReturnValue(startedAt + 1000);
      assert.equal(scheduler.runDue(startedAt + 1000).length, 1);
      await scheduler.tick(async () => undefined);
      const succeeded = scheduler.list()[0];
      assert.equal(typeof succeeded?.lastRun, 'number');
      assert.equal(succeeded?.lastFailure, undefined);
      assert.equal(succeeded?.attemptCount, 0);
    } finally {
      now.mockRestore();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RoutineScheduler：完成写回失败进入待对账，不因租约过期而重跑', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-routine-unknown-'));
  try {
    const store = join(root, 'routines.json');
    const scheduler = new RoutineScheduler(store, { leaseMs: 1000 });
    scheduler.add({
      name: 'pay',
      prompt: 'charge',
      modelAdapter: 'mock',
      schedule: { kind: 'interval', minutes: 1 },
    });
    const startedAt = 10_000;
    const now = vi.spyOn(Date, 'now').mockReturnValue(startedAt);
    let effects = 0;
    await tickWithFailedCompletion(scheduler, () => { effects += 1; });
    assert.equal(effects, 1);
    assert.equal(scheduler.runDue(startedAt + 1001).length, 0, '过期租约不得被直接重认领');
    now.mockReturnValue(startedAt + 1001);
    await scheduler.tick(async () => { effects += 1; });
    assert.equal(effects, 1, '结果未知期间不得再次执行');
    const row = scheduler.list()[0];
    assert.equal(typeof row?.reconcileRequired, 'string');
    assert.equal(scheduler.reconcile('pay', { attemptId: row!.attemptId!, ok: true, at: startedAt + 1001 }), true);
    const reconciled = scheduler.list()[0];
    assert.equal(reconciled?.reconcileRequired, undefined);
    assert.equal(reconciled?.lastRun, startedAt + 1001);
    assert.equal(reconciled?.occurrenceId, undefined);
    now.mockRestore();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RoutineScheduler：同一 occurrence 重试复用幂等键，但每次 attemptId 不同', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-routine-idempotency-'));
  try {
    const store = join(root, 'routines.json');
    const scheduler = new RoutineScheduler(store, {
      retry: { baseDelayMs: 1000, maxDelayMs: 1000, maxAttempts: 2 },
    });
    scheduler.add({
      name: 'charge',
      prompt: 'charge',
      modelAdapter: 'mock',
      schedule: { kind: 'interval', minutes: 1 },
    });
    const starts: Array<{ occurrenceId?: string | undefined; idempotencyKey?: string | undefined; attemptId?: string | undefined }> = [];
    const startedAt = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(startedAt);
    try {
      await scheduler.tick(async (routine) => {
        starts.push({ occurrenceId: routine.occurrenceId, idempotencyKey: routine.idempotencyKey, attemptId: routine.attemptId });
        throw new Error('temporary');
      });
      now.mockReturnValue(startedAt + 1000);
      await scheduler.tick(async (routine) => {
        starts.push({ occurrenceId: routine.occurrenceId, idempotencyKey: routine.idempotencyKey, attemptId: routine.attemptId });
        throw new Error('temporary');
      });
    } finally {
      now.mockRestore();
    }
    assert.equal(starts.length, 2);
    assert.equal(starts[0]?.occurrenceId, starts[1]?.occurrenceId);
    assert.equal(starts[0]?.idempotencyKey, starts[1]?.idempotencyKey);
    assert.notEqual(starts[0]?.attemptId, starts[1]?.attemptId);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RoutineScheduler：达到最大尝试次数后进入终态，不再自动调度', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-routine-terminal-'));
  try {
    const store = join(root, 'routines.json');
    const scheduler = new RoutineScheduler(store, {
      retry: { baseDelayMs: 1000, maxDelayMs: 1000, maxAttempts: 2 },
    });
    scheduler.add({
      name: 'terminal',
      prompt: 'run',
      modelAdapter: 'mock',
      schedule: { kind: 'interval', minutes: 1 },
    });
    const startedAt = Date.now();
    const now = vi.spyOn(Date, 'now').mockReturnValue(startedAt);
    try {
      await scheduler.tick(async () => {
        throw new Error('first');
      });
      now.mockReturnValue(startedAt + 1000);
      await scheduler.tick(async () => {
        throw new Error('second');
      });
      const routine = scheduler.list()[0];
      assert.equal(routine?.attemptCount, 2);
      assert.equal(routine?.terminalFailure, 'second');
      assert.equal(scheduler.runDue(startedAt + 10_000_000).length, 0);
    } finally {
      now.mockRestore();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RoutineScheduler：有界并发执行且多实例只认领一次', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-routine-concurrency-'));
  try {
    const store = join(root, 'routines.json');
    const first = new RoutineScheduler(store, { concurrency: 3 });
    for (let index = 0; index < 3; index += 1) {
      first.add({
        name: `parallel-${String(index)}`,
        prompt: 'run',
        modelAdapter: 'mock',
        schedule: { kind: 'interval', minutes: 1 },
      });
    }
    let active = 0;
    let maxActive = 0;
    await first.tick(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await delay(80);
      active -= 1;
    });
    assert.equal(maxActive, 3);

    const second = new RoutineScheduler(store, { concurrency: 3 });
    for (const routine of first.list()) first.markRun(routine.name, Date.now() - 120_000);
    const firstRuns: string[] = [];
    const secondRuns: string[] = [];
    await Promise.all([
      first.tick(async (routine) => {
        firstRuns.push(routine.name);
        await delay(40);
      }),
      second.tick(async (routine) => {
        secondRuns.push(routine.name);
        await delay(40);
      }),
    ]);
    assert.equal(firstRuns.length + secondRuns.length, 3);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RoutineScheduler：续租只更新本次认领的任务，其他作用域和未启用任务保持不变', async () => {
  const root = mkdtempSync(join(tmpdir(), 'routine-lease-scope-'));
  try {
    const scheduler = new RoutineScheduler(join(root, 'routines.json'), { leaseMs: 1000 });
    const task: Routine = {
      name: 'active', prompt: 'run', modelAdapter: 'mock', schedule: { kind: 'interval', minutes: 1 },
    };
    scheduler.add(task);
    scheduler.add({ ...task, name: 'disabled', enabled: false });
    scheduler.add({ ...task, name: 'elsewhere', scope: 'server' });
    const [active, ...others] = scheduler.list();
    const run = vi.fn(async (claimed: Routine) => {
      await vi.waitFor(() => {
        assert.ok((scheduler.list()[0]?.leaseUntil ?? 0) > (claimed.leaseUntil ?? 0));
      }, { timeout: 5000 });
    });
    await scheduler.tick(run);
    assert.equal(run.mock.calls.length, 1);
    assert.equal(run.mock.calls[0]?.[0].name, active?.name);
    const [finished, ...unchanged] = scheduler.list();
    assert.deepEqual(unchanged, others);
    assert.equal(typeof finished?.lastRun, 'number');
    assert.equal(finished?.lastFailure, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RoutineScheduler：续租写入失败时中止执行，正常返回也需对账才能确认完成', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-routine-heartbeat-'));
  const save = vi.spyOn(RoutineStore.prototype, 'saveAsync');
  try {
    const scheduler = new RoutineScheduler(join(root, 'routines.json'), { leaseMs: 1000 });
    scheduler.add({
      name: 'heartbeat', prompt: 'run', modelAdapter: 'mock', schedule: { kind: 'interval', minutes: 1 }, scope: 'server',
    });
    let reason: unknown;
    await scheduler.tick(async (_routine, signal) => {
      // 认领已写入。只让下一次续租写入失败，不修改调度器的心跳或续租实现。
      save.mockRejectedValueOnce('renew-failed');
      await vi.waitFor(() => assert.ok(signal.aborted), { timeout: 5000 });
      reason = signal.reason;
    }, 'server');
    assert.equal(reason, 'renew-failed');
    const pending = scheduler.list()[0]!;
    assert.equal(pending.lastRun, undefined);
    assert.ok(pending.reconcileRequired);
    assert.equal(pending.nextAttemptAt, undefined);
    assert.equal(scheduler.runDue(Date.now() + 60_000, 'server').length, 0);
    assert.ok(scheduler.reconcile('heartbeat', { attemptId: pending.attemptId, ok: true }, 'server'));
    const completed = scheduler.list()[0];
    assert.equal(typeof completed?.lastRun, 'number');
    assert.equal(completed?.leaseId, undefined);
    const writes = save.mock.calls.length;
    const unexpected = vi.fn(async () => undefined);
    await scheduler.tick(unexpected, 'server');
    assert.equal(unexpected.mock.calls.length, 0);
    assert.equal(save.mock.calls.length, writes);
  } finally {
    save.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});

test('RoutineScheduler：续租读到其他租约时拒绝写入，仍持有原租约的任务记录中止原因', async () => {
  const root = mkdtempSync(join(tmpdir(), 'routine-stale-renew-'));
  const load = vi.spyOn(RoutineStore.prototype, 'loadAsync');
  try {
    const scheduler = new RoutineScheduler(join(root, 'routines.json'), { leaseMs: 1000 });
    scheduler.add({ name: 'stale', prompt: 'run', modelAdapter: 'mock', schedule: { kind: 'interval', minutes: 1 } });
    await scheduler.tick(async (claimed, signal) => {
      // 只有这次续租读到不同的租约。收尾重新读取磁盘，不能覆盖成这个过时的快照。
      load.mockResolvedValueOnce({ routines: [{ ...claimed, leaseId: 'other' }] });
      await vi.waitFor(() => assert.ok(signal.aborted), { timeout: 5000 });
      return Promise.reject(signal.reason);
    });
    const pending = scheduler.list()[0]!;
    assert.equal(pending.lastRun, undefined);
    assert.ok(pending.reconcileRequired);
    assert.equal(pending.nextAttemptAt, undefined);
    assert.equal(scheduler.runDue(Date.now() + 60_000).length, 0);
    assert.ok(scheduler.reconcile('stale', {
      attemptId: pending.attemptId, ok: false, failure: 'routine 租约已丢失',
    }));
    const failed = scheduler.list()[0];
    assert.equal(failed?.lastFailure, 'routine 租约已丢失');
    assert.equal(failed.leaseId, undefined);
    assert.ok(failed.nextAttemptAt !== undefined);
  } finally {
    load.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});

test('RoutineScheduler：已失去的租约不能续期，迟到结果不覆盖其他调度器的提交', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-routine-lease-abort-'));
  try {
    const path = join(root, 'routines.json');
    const scheduler = new RoutineScheduler(path, { leaseMs: 1000 });
    const other = new RoutineScheduler(path);
    scheduler.add({
      name: 'abort', prompt: 'run', modelAdapter: 'mock', schedule: { kind: 'interval', minutes: 1 }, scope: 'server',
    });
    let reason: unknown;
    await scheduler.tick(async (claimed, signal) => {
      // 模拟其他持有者已写回。新的 markRun 拒绝没有原尝试归属的接管。
      assert.throws(() => other.markRun(claimed.name, 1, 'server'), { code: ErrorCode.CONFLICT });
      writeFileSync(path, JSON.stringify({ routines: [{ ...claimed, lastRun: 1, leaseId: undefined,
        leaseUntil: undefined, occurrenceId: undefined, attemptId: undefined, idempotencyKey: undefined }] }));
      await vi.waitFor(() => assert.ok(signal.aborted), { timeout: 5000 });
      reason = signal.reason;
      return Promise.reject(reason);
    }, 'server');
    assert.ok(reason instanceof AttestError);
    assert.equal(reason.code, ErrorCode.CONFLICT);
    assert.equal(reason.message, 'routine 租约已丢失');
    const committed = other.list()[0];
    assert.equal(committed?.lastRun, 1);
    assert.equal(committed?.leaseUntil, undefined);
    assert.equal(committed?.lastFailure, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RoutineScheduler：无效运行期参数返回机读错误', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-routine-runtime-input-'));
  try {
    const scheduler = new RoutineScheduler(join(root, 'routines.json'));
    assert.throws(
      () => scheduler.add(null as unknown as Routine),
      (error: unknown) => error instanceof AttestError && error.code === ErrorCode.INVALID_ARGUMENT,
    );
    assert.throws(
      () => scheduler.start(async () => undefined, Number.NaN),
      (error: unknown) => error instanceof AttestError && error.code === ErrorCode.INVALID_ARGUMENT,
    );
    assert.throws(
      () => scheduler.markRun('missing', Number.NaN),
      (error: unknown) => error instanceof AttestError && error.code === ErrorCode.INVALID_ARGUMENT,
    );
    assert.throws(
      () => scheduler.runDue(Number.NaN),
      (error: unknown) => error instanceof AttestError && error.code === ErrorCode.INVALID_ARGUMENT,
    );
    assert.throws(
      () => new RoutineScheduler(join(root, 'bad-concurrency.json'), { concurrency: 0 }),
      (error: unknown) => error instanceof AttestError && error.code === ErrorCode.INVALID_ARGUMENT,
    );
    assert.throws(
      () => new RoutineScheduler(join(root, 'bad-lease.json'), { leaseMs: 0 }),
      (error: unknown) => error instanceof AttestError && error.code === ErrorCode.INVALID_ARGUMENT,
    );
    const defaults = vi.spyOn(builtinDefaults, 'json').mockReturnValue({});
    try {
      assert.throws(
        () => new RoutineScheduler(join(root, 'bad-defaults.json')),
        (error: unknown) => error instanceof AttestError && error.code === ErrorCode.INVALID_ARGUMENT,
      );
    } finally {
      defaults.mockRestore();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RoutineStore：异步缺失文件与不可读路径均 fail-closed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-routine-store-'));
  try {
    const missing = new RoutineStore(join(root, 'missing.json'), () => true);
    assert.deepEqual(await missing.loadAsync(), { routines: [] });
    const directory = join(root, 'directory.json');
    mkdirSync(directory);
    const unreadable = new RoutineStore(directory, () => true);
    await assert.rejects(
      unreadable.loadAsync(),
      (error: unknown) => error instanceof AttestError && error.code === ErrorCode.STORAGE_CORRUPT,
    );
    const invalid = join(root, 'invalid.json');
    writeFileSync(invalid, JSON.stringify({ routines: [null] }));
    await assert.rejects(
      new RoutineStore(invalid, () => true).loadAsync(),
      (error: unknown) => error instanceof AttestError && error.code === ErrorCode.STORAGE_CORRUPT,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RoutineStore：持久化条目语义边界', () => {
  assert.equal(RoutineStore.isRoutine({
    name: 'x', prompt: 'p', modelAdapter: 'mock', schedule: { kind: 'interval' },
  }), false);
  assert.equal(RoutineStore.isRoutine({
    name: 'x', prompt: 'p', modelAdapter: 'mock', schedule: { kind: 'cron' },
  }), false);
  assert.equal(RoutineStore.isRoutine({
    name: 'x', prompt: 'p', modelAdapter: 'mock', schedule: { kind: 'interval', minutes: 1 }, leaseUntil: -1,
  }), false);
  assert.equal(RoutineStore.isRoutine({
    name: 'x', prompt: 'p', modelAdapter: 'mock', schedule: { kind: 'interval', minutes: 1 }, leaseId: '',
  }), false);
  assert.equal(RoutineStore.isRoutine({
    name: 'x', prompt: 'p', modelAdapter: 'mock', schedule: { kind: 'interval', minutes: 1 }, reconcileRequired: '',
  }), false);
  assert.equal(RoutineStore.isRoutine({
    name: 'x', prompt: 'p', modelAdapter: 'mock', schedule: { kind: 'interval', minutes: 1 }, terminalFailure: ' ',
  }), false);
  assert.equal(RoutineStore.isRoutine({
    name: 'x\u0000y', prompt: 'p', modelAdapter: 'mock', schedule: { kind: 'interval', minutes: 1 },
  }), false);
  assert.equal(RoutineStore.isRoutine({
    name: 'x', prompt: 'p', modelAdapter: 'mock', schedule: { kind: 'interval', minutes: 1 }, scope: 's\u0000x',
  }), false);
});

test('RoutineStore：校验时源文件已被移走，同步和异步读取都报告隔离失败', async () => {
  const root = mkdtempSync(join(tmpdir(), 'routine-isolation-race-'));
  try {
    const path = join(root, 'routines.json');
    const moved = join(root, 'moved.json');
    const content = JSON.stringify({ routines: [{
      name: 'job', prompt: 'run', modelAdapter: 'mock', schedule: { kind: 'interval', minutes: 1 },
    }] });
    const store = new RoutineStore(path, () => {
      renameSync(path, moved);
      return false;
    });
    const failure = { code: ErrorCode.STORAGE_CORRUPT, message: /invalid schedule: job \(isolation failed\)/u };
    writeFileSync(path, content);
    assert.throws(() => store.load(), failure);
    assert.equal(readFileSync(moved, 'utf8'), content);
    renameSync(moved, path);
    await assert.rejects(store.loadAsync(), failure);
    assert.equal(readFileSync(moved, 'utf8'), content);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RoutineScheduler：认领与收尾内部异常被隔离，不执行未认领任务', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-routine-tick-internal-'));
  try {
    const store = join(root, 'routines.json');
    const scheduler = new RoutineScheduler(store);
    scheduler.add({
      name: 'claim-failure',
      prompt: 'run',
      modelAdapter: 'mock',
      schedule: { kind: 'interval', minutes: 1 },
    });
    const load = vi.spyOn(RoutineStore.prototype, 'loadAsync')
      .mockResolvedValueOnce({ routines: scheduler.list() })
      .mockRejectedValueOnce(new Error('due-load-failed'));
    const run = vi.fn(async () => undefined);
    try {
      await scheduler.tick(run);
      assert.equal(load.mock.calls.length, 2);
      assert.equal(run.mock.calls.length, 0);
    } finally {
      load.mockRestore();
    }

    // 另一方已完成并清除了租约。本轮的旧结果不得覆盖实际写入的时间。
    const other = new RoutineScheduler(store);
    await scheduler.tick(async claimed => {
      assert.throws(() => other.markRun('claim-failure', 1), { code: ErrorCode.CONFLICT });
      writeFileSync(store, JSON.stringify({ routines: [{ ...claimed, lastRun: 1, leaseId: undefined,
        leaseUntil: undefined, occurrenceId: undefined, attemptId: undefined, idempotencyKey: undefined }] }));
    });
    assert.equal(scheduler.list()[0]?.lastRun, 1);
    await tickWithFailedCompletion(scheduler);
    assert.equal(scheduler.list()[0]?.lastRun, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RoutineScheduler：非 Error 失败、markRun 失败与 start tick 异常', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-routine-errors-'));
  try {
    const store = join(root, 'routines.json');
    const scheduler = new RoutineScheduler(store);
    scheduler.add({
      name: 'run-string',
      prompt: 'run',
      modelAdapter: 'mock',
      schedule: { kind: 'interval', minutes: 1 },
      scope: 'server',
    });
    await scheduler.tick(async () => {
      throw 'run-string';
    }, 'server');

    const markFailing = new (class extends RoutineScheduler {
      public override markRun(): void {
        throw 'mark-string';
      }
    })(store);
    await markFailing.tick(async () => undefined, 'server');

    const tickFailing = new (class extends RoutineScheduler {
      public override async tick(): Promise<void> {
        throw 'tick-string';
      }
    })(store);
    tickFailing.start(async () => undefined, 5, 'server');
    await delay(20);
    tickFailing.stop();

    const errorFailing = new (class extends RoutineScheduler {
      public override async tick(): Promise<void> {
        throw new Error('tick-error');
      }
    })(store);
    errorFailing.start(async () => undefined, 5, 'server');
    await delay(20);
    errorFailing.stop();

    const storeFailing = new (class extends RoutineScheduler {
      public override runDue(): Routine[] {
        throw 'store-string';
      }
    })(store);
    await storeFailing.tick(async () => undefined, 'server');

    const lockedStore = join(root, 'locked.json');
    const lockedScheduler = new RoutineScheduler(lockedStore);
    const lock = new FileLock(lockedStore, { waitMs: 0, leaseMs: 10_000 });
    assert.equal(lock.tryAcquire(), true);
    try {
      assert.throws(() =>
        lockedScheduler.add({
          name: 'locked',
          prompt: 'run',
          modelAdapter: 'mock',
          schedule: { kind: 'interval', minutes: 1 },
        }),
      );
    } finally {
      lock.release();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RoutineScheduler：reconcile 参数/状态 fail-closed，失败对账按尝试次数收敛终态', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-routine-reconcile-'));
  try {
    const store = join(root, 'routines.json');
    assert.throws(() => new RoutineScheduler(store, {
      retry: { baseDelayMs: 2_000, maxDelayMs: 1_000, maxAttempts: 2 },
    }), /baseDelayMs/u);
    const scheduler = new RoutineScheduler(store, {
      leaseMs: 1_000,
      retry: { baseDelayMs: 1_000, maxDelayMs: 1_000, maxAttempts: 2 },
    });
    scheduler.add({
      name: 'charge',
      prompt: 'charge',
      modelAdapter: 'mock',
      schedule: { kind: 'interval', minutes: 1 },
    });
    assert.throws(() => scheduler.reconcile('charge', { ok: true, at: -1 }), /非负有限/u);
    assert.throws(() => scheduler.reconcile('charge', { ok: false, failure: '  ' }), /failure 摘要/u);
    assert.throws(() => scheduler.reconcile('charge', { ok: true }), /没有待对账/u);
    assert.equal(scheduler.reconcile('missing', { ok: true }), false);

    const clock = vi.spyOn(Date, 'now').mockReturnValue(10_000);
    try {
      const due = scheduler.runDue(10_000);
      assert.equal(due.length, 1);
      await tickWithFailedCompletion(scheduler);
      clock.mockReturnValue(11_001);
      await scheduler.tick(async () => undefined);
      assert.equal(typeof scheduler.list()[0]?.reconcileRequired, 'string');
      const occurrenceBefore = scheduler.list()[0]!.occurrenceId;
      assert.equal(typeof occurrenceBefore, 'string');
      assert.equal(scheduler.reconcile('charge', { attemptId: scheduler.list()[0]!.attemptId!, ok: false, failure: 'transient', at: 11_001 }), true);
      const retry = scheduler.list()[0]!;
      assert.equal(retry.terminalFailure, undefined);
      assert.equal(retry.occurrenceId, occurrenceBefore);
      assert.ok((retry.nextAttemptAt ?? 0) > 11_001);

      const retryAt = retry.nextAttemptAt!;
      const beforeRetry = scheduler.runDue(retryAt);
      assert.equal(beforeRetry.length, 1);
      clock.mockReturnValue(retryAt);
      await tickWithFailedCompletion(scheduler);
      clock.mockReturnValue(retryAt + 1_001);
      await scheduler.tick(async () => undefined);
      const awaiting = scheduler.list()[0]!;
      assert.equal(typeof awaiting.reconcileRequired, 'string');
      assert.throws(() => scheduler.reconcile('charge', {
        ok: true, at: retryAt - 1,
      }), /不得早于/u);
      assert.equal(scheduler.reconcile('charge', { attemptId: awaiting.attemptId!, ok: false, failure: 'permanent', at: retryAt + 1_001 }), true);
      const terminal = scheduler.list()[0]!;
      assert.equal(terminal.terminalFailure, 'permanent');
      assert.equal(terminal.occurrenceId, undefined);
      assert.equal(terminal.idempotencyKey, undefined);
      assert.equal(scheduler.runDue(retryAt + 10_000).length, 0);
    } finally {
      clock.mockRestore();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RoutineScheduler：claim 阶段异常只告警不执行回调', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-routine-claim-fail-'));
  try {
    const store = join(root, 'routines.json');
    const scheduler = new RoutineScheduler(store);
    scheduler.add({
      name: 'claim-fail',
      prompt: 'run',
      modelAdapter: 'mock',
      schedule: { kind: 'interval', minutes: 1 },
    });
    const save = vi.spyOn(RoutineStore.prototype, 'saveAsync')
      .mockRejectedValueOnce(new Error('claim store unavailable'));
    const run = vi.fn(async () => undefined);
    try {
      await scheduler.tick(run);
      assert.equal(save.mock.calls.length, 1);
      assert.equal(run.mock.calls.length, 0);
      assert.equal(scheduler.list()[0]?.leaseId, undefined);
    } finally {
      save.mockRestore();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
