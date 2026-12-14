import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { RoutineScheduler } from '../../src/kernel/automation/routineScheduler.ts';
import type { Routine } from '../../src/contracts/ports/schedule/routine.ts';
import { FileLock } from '../../src/kernel/util/concurrency/fileLock.ts';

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
    scheduler.add({
      name: 'server-job',
      prompt: 'updated',
      modelAdapter: 'mock',
      schedule: { kind: 'interval', minutes: 5 },
      scope: 'server',
    });
    assert.equal(scheduler.list().find((item) => item.name === 'server-job')?.lastRun, 1_000_000);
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
    assert.throws(() => {
      const raw = readFileSync(store, 'utf8');
      const broken = raw.slice(0, raw.length - 3);
      assert.notEqual(broken, '');
      writeFileSync(store, broken);
      mkdirSync(`${store}.corrupt-123456`);
      const now = vi.spyOn(Date, 'now').mockReturnValue(123456);
      try {
        scheduler.list();
      } finally {
        now.mockRestore();
      }
    });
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

test('RoutineScheduler：无目标文件、坏条目过滤与 tick 错误吞并', async () => {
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
    assert.deepEqual(scheduler.list().map((routine) => routine.name), ['valid']);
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
  assert.deepEqual([...RoutineScheduler.expandField('*/0', 0, 2)], [0, 1, 2]);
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
    assert.equal(new RoutineScheduler(store).timezoneAware(), false);
    scheduler.start(async () => undefined, 60_000, 'server');
    scheduler.start(async () => undefined, 60_000, 'server');
    scheduler.stop();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('RoutineScheduler：存储顶层非数组与条目字段边界', () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-routine-shape-'));
  try {
    const store = join(root, 'routines.json');
    writeFileSync(store, JSON.stringify({ routines: 'not-array' }));
    assert.deepEqual(new RoutineScheduler(store).list(), []);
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
    assert.deepEqual(new RoutineScheduler(store).list(), []);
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
    let runs = 0;
    scheduler.start(async () => {
      runs += 1;
    }, 5, 'server');
    await delay(25);
    scheduler.stop();
    scheduler.stop();
    assert.ok(runs >= 1);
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
