/**
 * `MaintenanceRunner` 判据（R26 自应用侧收编，2026-11-21）：四件维护的统一编排契约。
 *
 * 全部离线可判：home / env / 判活 / 时钟均可注入。钉住四条纪律：
 *  1. **全 best-effort**：任何子步骤失败都不外抛（报告如实，serve 启动路径在调）；
 *  2. **`ATTESTKERN_MAINTENANCE=off` 一键全关**（enabled=false + 停用原因）；
 *  3. **旋钮层级**：显式选项 > `limits` 配置段 > env > `defaults/limits.json` 数据默认值；
 *  4. **dry-run 只报告不删除**。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import { MaintenanceRunner } from '../../src/kernel/maintenance/maintenanceRunner.ts';

const homes: string[] = [];

afterEach(() => {
  for (const dir of homes) rmSync(dir, { recursive: true, force: true });
  homes.length = 0;
});

/** 开一个新临时 home（隔离各用例；AttestHome.dir(home) 解析为 home 下的 .attestkern）。 */
const newHome = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-k-maint-'));
  homes.push(dir);
  mkdirSync(join(dir, '.attestkern', 'tmp'), { recursive: true });
  return dir;
}

/** 注入 env（缺省无旋钮）。 */
const envOf = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => {
  return { ...extra };
}

test('ATTESTKERN_MAINTENANCE=off/0/false 一键全关（enabled=false + 停用原因）', () => {
  for (const value of ['off', '0', 'false', 'OFF']) {
    const report = MaintenanceRunner.run({
      home: newHome(),
      env: envOf({ ATTESTKERN_MAINTENANCE: value }),
    });
    assert.equal(report.enabled, false, value);
    assert.equal(report.reason, 'ATTESTKERN_MAINTENANCE=off');
    assert.equal(report.pidSwept.length, 0);
  }
});

test('run 全 best-effort：会话目录不存在 / 坏环境变量都不外抛，报告如实', () => {
  const report = MaintenanceRunner.run({
    home: newHome(),
    env: envOf({ ATTESTKERN_GC_KEEP: 'garbage', ATTESTKERN_GC_MAX_AGE_DAYS: '-3' }),
    aliveFn: () => true,
  });
  assert.equal(report.enabled, true);
  // SessionGc 对缺失目录返回空账报告（best-effort 的另一半：GC 自己不抛，null 只在 GC 外抛时出现）。
  assert.ok(report.sessions !== null);
  assert.equal(report.sessions.deletedGroups.length, 0);
  assert.equal(report.sessions.freedBytes, 0);
  assert.ok(Array.isArray(report.tmp));
});

test('dry-run：陈旧 serve 记录只报告不删除；实跑清掉', () => {
  const dir = newHome();
  const record = {
    pid: 424242,
    host: '127.0.0.1',
    port: 8787,
    startedAt: '2026-11-21T00:00:00.000Z',
    workspace: '/tmp/ws',
    version: 'test',
  };
  // 按 ServeInstance 的路径约定写一条死进程记录（维护编排按 AttestHome.dir(home) 整体扫）。
  writeFileSync(join(dir, '.attestkern', 'serve-8787.pid'), JSON.stringify(record), 'utf8');
  const dry = MaintenanceRunner.run({ home: dir, aliveFn: () => false, dryRun: true });
  assert.equal(dry.pidSwept.length, 1, 'dry-run 报告「将会被清扫」');
  assert.equal(dry.pidSwept[0]?.pid, 424242);
  const real = MaintenanceRunner.run({ home: dir, aliveFn: () => false });
  assert.equal(real.pidSwept.length, 1, '实跑清掉');
});

test('gcParamsFromEnv：合法值生效 / 非法值忽略回落（旋钮写错不许维护停摆）', () => {
  const base = { keepNewest: 5, maxAgeMs: 1000, maxBytes: 2000 };
  assert.deepEqual(
    MaintenanceRunner.gcParamsFromEnv(
      { ATTESTKERN_GC_KEEP: '7', ATTESTKERN_GC_MAX_AGE_DAYS: '3', ATTESTKERN_GC_MAX_BYTES: '4096' },
      base,
    ),
    { keepNewest: 7, maxAgeMs: 3 * 24 * 60 * 60 * 1000, maxBytes: 4096 },
  );
  assert.deepEqual(
    MaintenanceRunner.gcParamsFromEnv(
      { ATTESTKERN_GC_KEEP: '-1', ATTESTKERN_GC_MAX_AGE_DAYS: 'x', ATTESTKERN_GC_MAX_BYTES: '0' },
      base,
    ),
    base,
    '非法值一律回落',
  );
});

test('层级解析无副作用：limits 配置段与 env 同设时 run 不抛且 enabled', () => {
  const report = MaintenanceRunner.run({
    home: newHome(),
    env: envOf({ ATTESTKERN_GC_KEEP: '1' }),
    limits: { keepNewest: 9 },
    aliveFn: () => true,
  });
  assert.equal(report.enabled, true);
  // keepNewest 生效值由 SessionGc 自己的判据覆盖（单一真源，不在此复测）。
});

test('summarize / formatBytes：一行人话（数字口径钉住）', () => {
  assert.equal(MaintenanceRunner.formatBytes(0), '0 B');
  assert.equal(MaintenanceRunner.formatBytes(1023), '1023 B');
  assert.equal(MaintenanceRunner.formatBytes(1024), '1.0 KB');
  assert.equal(MaintenanceRunner.formatBytes(13 * 1024 * 1024), '13.0 MB');
  const off = MaintenanceRunner.summarize({
    enabled: false,
    dryRun: false,
    reason: 'ATTESTKERN_MAINTENANCE=off',
    tmp: [],
    pidSwept: [],
    sessions: null,
    sessionTempFiles: 0,
  });
  assert.match(off, /停用/u);
});

test('schedule：配置段 intervalHours 高于 env / unref 不挡退出', () => {
  const calls: number[] = [];
  const originalSetInterval = globalThis.setInterval;
  const fakeSetInterval = ((_handler: () => void, ms: number) => {
    calls.push(ms);
    return { unref: (): void => undefined } as unknown as NodeJS.Timeout;
  }) as typeof setInterval;
  globalThis.setInterval = fakeSetInterval;
  try {
    const timer = MaintenanceRunner.schedule(
      () => MaintenanceRunner.run({}),
      { ATTESTKERN_MAINTENANCE_INTERVAL_HOURS: '2' },
      9,
    );
    assert.equal(calls[0], 9 * 60 * 60 * 1000, '配置段 intervalHours 高于 env');
    assert.ok(timer !== undefined);
    const envTimer = MaintenanceRunner.schedule(
      () => MaintenanceRunner.run({}),
      { ATTESTKERN_MAINTENANCE_INTERVAL_HOURS: '2' },
    );
    assert.equal(calls[1], 2 * 60 * 60 * 1000, '无配置段时取 env');
    assert.ok(envTimer !== undefined);
  } finally {
    globalThis.setInterval = originalSetInterval;
  }
});

test('startup：真清了东西才打印一行 + 挂周期定时器；停用时不打印不挂（ATTESTKERN_HOME 注入 ⇒ hermetic）', () => {
  const writes: string[] = [];
  const stderr = { write: (chunk: string): void => {
    writes.push(chunk);
  } };
  const intervals: number[] = [];
  const originalSetInterval = globalThis.setInterval;
  globalThis.setInterval = ((_handler: () => void, ms: number) => {
    intervals.push(ms);
    // 不在这里同步触发 handler：启动路径的巡检是异步的，立即执行会让它的尾部落到后续断言
    // 之后（并行负载下随机多一条 write）。本用例只关心「挂没挂 / 间隔多少」。
    return { unref: (): void => undefined } as unknown as NodeJS.Timeout;
  }) as typeof setInterval;
  try {
    // ① 停用（ATTESTKERN_MAINTENANCE=off）：不打印、不挂定时器。
    MaintenanceRunner.startup(stderr, undefined, {
      env: envOf({ ATTESTKERN_MAINTENANCE: 'off' }),
      home: newHome(),
    });
    assert.equal(writes.length, 0, '停用 ⇒ 静默');
    assert.equal(intervals.length, 0, '停用 ⇒ 不挂周期');
    // ② 有东西可清：死进程记录（注入 home 内）⇒ 打印摘要 + 挂定时器（数据默认间隔 6h）。
    const dir = newHome();
    const record = {
      pid: 424242,
      host: '127.0.0.1',
      port: 8787,
      startedAt: '2026-11-21T00:00:00.000Z',
      workspace: '/tmp/ws',
      version: 'test',
    };
    writeFileSync(join(dir, '.attestkern', 'serve-8787.pid'), JSON.stringify(record), 'utf8');
    MaintenanceRunner.startup(stderr, undefined, { home: dir });
    assert.equal(writes.length, 1, '真清了东西才打印');
    assert.match(writes[0] ?? '', /维护巡检：/u);
    assert.match(writes[0] ?? '', /陈旧实例记录 1/u);
    assert.equal(intervals.length, 1);
    assert.equal(intervals[0], 6 * 60 * 60 * 1000, '数据默认间隔 6 小时');
    // ③ 干净 home：无东西可清 ⇒ 不打印（避免每次启动刷屏），但仍挂周期。
    MaintenanceRunner.startup(stderr, undefined, { home: newHome() });
    assert.equal(writes.length, 1, '无东西可清 ⇒ 静默');
    assert.equal(intervals.length, 2, '周期照挂');
  } finally {
    globalThis.setInterval = originalSetInterval;
  }
});
