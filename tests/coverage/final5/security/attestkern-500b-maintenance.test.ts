/**
 * 覆盖补收口（批次 500b）：维护域残余分支。
 *
 * 基线（rows11）：
 *  - `maintenance/sessionGc.ts` 5 语句 / 7 分支（默认策略旋钮、跨目录排序、扫描竞态）；
 *  - `maintenance/maintenanceRunner.ts` 4 语句 / 10 分支（env 解析、best-effort 兜错、人话摘要）；
 *  - `maintenance/serveInstance.ts` 0 语句 / 7 分支 / 2 函数（脏记录字段回落、缺省判活注入）；
 *  - `maintenance/sessionStorageLocation.ts` 0 语句 / 1 分支（空白 env 回落）。
 *
 * 判据全部落在独立临时目录 + 受控时钟；涉及真实进程的只有「不存在 pid」的判活探针，
 * 不写用户归属根（`ATTESTKERN_HOME`/`ATTESTKERN_SESSIONS_DIR` 均在 finally 里还原）。
 */
import assert from 'node:assert/strict';
import { mkdirSync,mkdtempSync,rmSync,utimesSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll,test } from 'vitest';

import { MaintenanceRunner } from '../../../../src/kernel/maintenance/maintenanceRunner.ts';
import { ServeInstance } from '../../../../src/kernel/maintenance/serveInstance.ts';
import { SessionGc } from '../../../../src/kernel/maintenance/sessionGc.ts';
import { SessionStorageLocation } from '../../../../src/kernel/maintenance/sessionStorageLocation.ts';
import { ENV } from '../../../../src/contracts/ports/config/envName.ts';
import { AttestHome } from '../../../../src/kernel/util/attestHome.ts';

const roots: string[] = [];

/** 新建独立临时根（afterAll 统一清理）。 */
const rootOf = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-500b-maint-'));
  roots.push(root);
  return root;
};

/** 受控 mtime。 */
const touchAt = (path: string, atMs: number): void => {
  const seconds = atMs / 1000;
  utimesSync(path, seconds, seconds);
};

/** 合法 serve 实例记录。 */
const record = (port: number, pid: number): {
  pid: number;
  port: number;
  host: string;
  startedAt: string;
  workspace: string;
  version: string;
} => ({
  pid,
  port,
  host: '127.0.0.1',
  startedAt: '2026-12-06T00:00:00.000Z',
  workspace: '/ws',
  version: 'test',
});

/** 不可能存在的 pid（判活必为死）。 */
const DEAD_PID = 2_147_483_646;

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

test('SessionGc：完全缺省选项时按数据默认值运行（ATTESTKERN_SESSIONS_DIR 重定向到临时目录）', () => {
  const root = rootOf();
  const sessions = join(root, 'sessions');
  mkdirSync(sessions, { recursive: true });
  const fresh = join(sessions, 'fresh.jsonl');
  writeFileSync(fresh, '{"type":"user"}\n');
  const previous = process.env[SessionStorageLocation.ENV_DIR];
  try {
    process.env[SessionStorageLocation.ENV_DIR] = sessions;
    const report = SessionGc.run();
    assert.equal(report.dryRun, false);
    assert.equal(report.groupsScanned, 1);
    assert.equal(report.deletedGroups.length, 0, 'keepNewest 缺省保护最新会话');
  } finally {
    if (previous === undefined) delete process.env[SessionStorageLocation.ENV_DIR];
    else process.env[SessionStorageLocation.ENV_DIR] = previous;
  }
});

test('SessionGc：跨目录排序 —— 归档先于主目录（三元两支都要走到）', () => {
  const root = rootOf();
  const sessions = join(root, 'sessions');
  const archive = join(sessions, 'archive');
  mkdirSync(archive, { recursive: true });
  const now = Date.now();
  const mainOlder = join(sessions, 'main_older.jsonl');
  const mainNew = join(sessions, 'main_new.jsonl');
  const archived = join(archive, 'archived.jsonl');
  writeFileSync(mainOlder, 'x'.repeat(100));
  writeFileSync(mainNew, 'x'.repeat(100));
  writeFileSync(archived, 'y'.repeat(100));
  touchAt(mainOlder, now - 3_000);
  touchAt(archived, now - 2_000);
  touchAt(mainNew, now - 1_000);

  const report = SessionGc.run({
    sessionsDir: sessions,
    keepNewest: 0,
    maxAgeMs: 1,
    maxBytes: 1024,
    now,
  });
  assert.equal(report.deletedGroups[0], archived, '归档（冷存储）整组先删');
  assert.equal(report.deletedGroups[1], mainOlder, '主目录内最老先删');
  assert.equal(report.deletedGroups.length, 3);
});

test('SessionStorageLocation：空白 env 与空白显式值都回落默认目录', () => {
  const previous = process.env[SessionStorageLocation.ENV_DIR];
  try {
    process.env[SessionStorageLocation.ENV_DIR] = '   ';
    assert.equal(
      SessionStorageLocation.defaultDir(),
      AttestHome.sessionsDir(),
      '纯空白 ATTESTKERN_SESSIONS_DIR 视为未设置',
    );
    assert.equal(
      SessionStorageLocation.resolve('/ws', '   '),
      SessionStorageLocation.defaultDir(),
      '空白 --storage-dir 视为未给',
    );
    assert.equal(
      SessionStorageLocation.resolve(process.cwd(), 'relative/dir'),
      join(process.cwd(), 'relative/dir'),
      '相对显式值按工作区解析',
    );
  } finally {
    if (previous === undefined) delete process.env[SessionStorageLocation.ENV_DIR];
    else process.env[SessionStorageLocation.ENV_DIR] = previous;
  }
});

test('ServeInstance：缺省路径解析与最小记录读回（缺字段回落空串）', () => {
  const parent = rootOf();
  assert.equal(ServeInstance.dirOf(parent), AttestHome.dir(parent));
  assert.equal(ServeInstance.pathFor(8787, parent), join(AttestHome.dir(parent), 'serve-8787.pid'));
  assert.ok(ServeInstance.dirOf().length > 0);
  assert.ok(ServeInstance.pathFor(8787).endsWith('serve-8787.pid'));

  const dir = rootOf();
  const path = join(dir, 'serve-9.pid');
  writeFileSync(path, JSON.stringify({ pid: 9, port: 9 }), 'utf8');
  const read = ServeInstance.read(path);
  assert.deepEqual(read, {
    pid: 9,
    port: 9,
    host: '',
    startedAt: '',
    workspace: '',
    version: '',
  });
  assert.equal(ServeInstance.describe(read!), 'pid=9 记录文件 serve-9.pid');
});

test('ServeInstance.announce：不传路径时按端口推导（ATTESTKERN_HOME 重定向到临时根）', () => {
  const home = rootOf();
  const previous = process.env[AttestHome.ENV_HOME];
  try {
    process.env[AttestHome.ENV_HOME] = home;
    const written = ServeInstance.announce(record(9310, 77));
    assert.equal(written, join(home, 'serve-9310.pid'));
    assert.equal(ServeInstance.read(written)?.pid, 77);
  } finally {
    if (previous === undefined) delete process.env[AttestHome.ENV_HOME];
    else process.env[AttestHome.ENV_HOME] = previous;
  }
});

test('ServeInstance.read：JSON null 与非对象、缺 port 一律当无记录', () => {
  const dir = rootOf();
  const nullPath = join(dir, 'serve-null.pid');
  writeFileSync(nullPath, 'null', 'utf8');
  assert.equal(ServeInstance.read(nullPath), null);
  const primitivePath = join(dir, 'serve-primitive.pid');
  writeFileSync(primitivePath, '42', 'utf8');
  assert.equal(ServeInstance.read(primitivePath), null);
  const noPortPath = join(dir, 'serve-noport.pid');
  writeFileSync(noPortPath, JSON.stringify({ pid: 3 }), 'utf8');
  assert.equal(ServeInstance.read(noPortPath), null);
});

test('ServeInstance：判活/退役/清扫的缺省注入实现（不传 aliveFn）', () => {
  const dir = rootOf();
  assert.equal(ServeInstance.isAlive(DEAD_PID), false, '缺省探针把不存在的 pid 判死');
  assert.equal(ServeInstance.isAlive(DEAD_PID, () => undefined), true);

  const single = ServeInstance.pathFor(9001, dir);
  ServeInstance.announce(record(9001, DEAD_PID), single);
  assert.equal(ServeInstance.sweep(single).swept, true, '缺省 aliveFn 清扫死记录');

  const all = ServeInstance.pathFor(9002, dir);
  ServeInstance.announce(record(9002, DEAD_PID), all);
  const swept = ServeInstance.sweepAll(dir);
  assert.equal(swept.length, 1);
  assert.equal(swept[0]?.port, 9002);
  assert.deepEqual(ServeInstance.sweepAll(join(dir, 'missing')), [], '目录不可读返回空账');
});

test('MaintenanceRunner.gcParamsFromEnv：合法值生效、非法值与 0 回落', () => {
  const base = { keepNewest: 5, maxAgeMs: 1_000, maxBytes: 2_000 };
  assert.deepEqual(MaintenanceRunner.gcParamsFromEnv({}, base), base);
  assert.deepEqual(
    MaintenanceRunner.gcParamsFromEnv(
      {
        [ENV.gcKeep]: '3',
        [ENV.gcMaxAgeDays]: '2',
        [ENV.gcMaxBytes]: '4096',
      },
      base,
    ),
    { keepNewest: 3, maxAgeMs: 2 * 24 * 60 * 60 * 1000, maxBytes: 4096 },
  );
  assert.deepEqual(
    MaintenanceRunner.gcParamsFromEnv(
      {
        [ENV.gcKeep]: '-1',
        [ENV.gcMaxAgeDays]: 'nope',
        [ENV.gcMaxBytes]: 'Infinity',
      },
      base,
    ),
    base,
  );
  assert.equal(
    MaintenanceRunner.gcParamsFromEnv({ [ENV.gcKeep]: '0' }, base).keepNewest,
    0,
  );
  assert.equal(
    MaintenanceRunner.gcParamsFromEnv({ [ENV.gcMaxAgeDays]: '0' }, base).maxAgeMs,
    base.maxAgeMs,
  );
  assert.equal(
    MaintenanceRunner.gcParamsFromEnv({ [ENV.gcMaxBytes]: '0' }, base).maxBytes,
    base.maxBytes,
  );
});

test('MaintenanceRunner.run：判活注入抛错时整轮不崩（best-effort 兜错）', () => {
  const home = rootOf();
  const dir = AttestHome.dir(home);
  mkdirSync(dir, { recursive: true });
  ServeInstance.announce(record(9100, 42), ServeInstance.pathFor(9100, home));

  const report = MaintenanceRunner.run({
    home,
    tmpRoots: [],
    sessionsDir: join(home, 'sessions'),
    aliveFn: () => {
      throw new Error('probe down');
    },
    env: {},
    now: Date.now(),
  });
  assert.equal(report.enabled, true);
  assert.deepEqual(report.pidSwept, [], '判活异常时跳过本轮 pid 清扫');
});

test('MaintenanceRunner.summarize/formatBytes：停用、会话明细与人话单位', () => {
  const disabled = MaintenanceRunner.summarize({
    enabled: false,
    dryRun: false,
    tmp: [],
    pidSwept: [],
    sessions: null,
    sessionTempFiles: 0,
  });
  assert.match(disabled, /维护巡检已停用/u);

  const summary = MaintenanceRunner.summarize({
    enabled: true,
    dryRun: false,
    tmp: [{ scanned: 1, matched: [], removed: 2, skipped: [], dryRun: false, errors: [] }],
    pidSwept: [record(1, 2)],
    sessions: {
      groupsScanned: 2,
      totalBytes: 100,
      deletedGroups: ['/s/a.jsonl', '/s/a.jsonl.summary.json', '/s/b.jsonl'],
      deletedAttachments: ['/s/attachments/x.png'],
      freedBytes: 1024 * 1024,
      skipped: [],
      dryRun: false,
    },
    sessionTempFiles: 0,
  });
  assert.match(summary, /临时条目 2/u);
  assert.match(summary, /会话组 2/u, '同组 jsonl + sidecar 只计一组');
  assert.match(summary, /孤儿附件 1/u);
  assert.match(summary, /1\.0 MB/u);

  assert.equal(MaintenanceRunner.formatBytes(10), '10 B');
  assert.equal(MaintenanceRunner.formatBytes(2048), '2.0 KB');
  assert.equal(MaintenanceRunner.formatBytes(1024 ** 3), '1.0 GB');
  assert.equal(MaintenanceRunner.formatBytes(1024 ** 4), '1.0 TB');
});

test('MaintenanceRunner.run：limits 配置段覆盖会话年龄（高于 env 低于显式选项）', () => {
  const home = rootOf();
  const sessions = join(home, 'sessions');
  mkdirSync(sessions, { recursive: true });
  const now = Date.now();
  const old = join(sessions, 'old.jsonl');
  writeFileSync(old, '{"type":"user"}\n');
  touchAt(old, now - 3 * 24 * 60 * 60 * 1000);

  const report = MaintenanceRunner.run({
    home,
    tmpRoots: [],
    sessionsDir: sessions,
    keepNewest: 0,
    limits: { maxAgeDays: 1, maxBytes: 1024 * 1024, keepNewest: 0, tmpOlderThanMs: 1_000 },
    env: {},
    now,
  });
  assert.equal(report.enabled, true);
  assert.deepEqual(report.sessions?.deletedGroups, [old], 'limits.maxAgeDays 生效');
});

test('MaintenanceRunner.summarize：sessions 为 null 时释放字节按 0', () => {
  const text = MaintenanceRunner.summarize({
    enabled: true,
    dryRun: false,
    tmp: [],
    pidSwept: [],
    sessions: null,
    sessionTempFiles: 0,
  });
  assert.match(text, /释放 0 B/u);
});

test('MaintenanceRunner.startup：显式 limits 与 overrides 都参与（对象展开两支）', () => {
  const home = rootOf();
  const lines: string[] = [];
  MaintenanceRunner.startup(
    {
      write: (chunk) => {
        lines.push(chunk);
      },
    },
    { intervalHours: 6, tmpOlderThanMs: 1_000 },
    { env: {}, home },
  );
  for (const line of lines) assert.match(line, /维护巡检/u);

  const disabled: string[] = [];
  MaintenanceRunner.startup(
    {
      write: (chunk) => {
        disabled.push(chunk);
      },
    },
    { intervalHours: 6 },
    { env: { [ENV.maintenance]: 'off' } },
  );
  assert.deepEqual(disabled, [], '停用 ⇒ 静默');
});

test('MaintenanceRunner.schedule：env 间隔非法时回落默认且定时器可立即清理', () => {
  let calls = 0;
  const timer = MaintenanceRunner.schedule(
    () => {
      calls += 1;
      return {
        enabled: true,
        dryRun: false,
        tmp: [],
        pidSwept: [],
        sessions: null,
        sessionTempFiles: 0,
      };
    },
    { [ENV.maintenanceIntervalHours]: 'not-a-number' },
  );
  clearInterval(timer);
  assert.equal(calls, 0);
});
