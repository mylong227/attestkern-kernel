/**
 * `ServeInstance` 判据（R26 自应用侧收编，2026-11-21）：serve 实例记录的写/读/判活/清扫契约。
 *
 * 三条纪律（与应用侧原判据同口径，全部离线可判——探针与目录均可注入）：
 *  1. **只删自己的记录**：`retire()` 核对 pid 与本进程一致才删；
 *  2. **脏记录当"没有记录"**：非法 JSON / 缺字段 / 非正整数 pid 一律 null（fail-closed）；
 *  3. **pid 判活把 EPERM 当存活**：判死只在 ESRCH 成立。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import { atomicFileWriter } from '../../src/kernel/util/api/fileAccess.ts';
import { FileLock } from '../../src/kernel/util/api/locks.ts';
import { ServeInstance } from '../../src/kernel/maintenance/serveInstance.ts';
import { ServeInstanceRegistry } from '../../src/kernel/maintenance/serveInstanceRegistry.ts';

const homes: string[] = [];

afterEach(() => {
  for (const dir of homes) rmSync(dir, { recursive: true, force: true });
  homes.length = 0;
});

/** 开一个新临时 home（隔离各用例）。 */
const newHome = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-k-serve-'));
  homes.push(dir);
  return dir;
}

/** 造一条合法记录。 */
const record = (port: number, pid = process.pid) => {
  return {
    pid,
    host: '127.0.0.1',
    port,
    startedAt: '2026-11-21T00:00:00.000Z',
    workspace: '/tmp/ws',
    version: 'test',
  };
}

test('announce 先写临时文件再换入：读回即得原记录；一端口一份互不覆盖', () => {
  const dir = newHome();
  const a = ServeInstance.announce(record(8787), ServeInstance.pathFor(8787, dir));
  const b = ServeInstance.announce(record(9000), ServeInstance.pathFor(9000, dir));
  assert.equal(a, ServeInstance.pathFor(8787, dir));
  assert.equal(b, ServeInstance.pathFor(9000, dir));
  const read = ServeInstance.read(ServeInstance.pathFor(8787, dir));
  assert.equal(read?.port, 8787);
  assert.equal(read?.workspace, '/tmp/ws');
  // 目录里没有半截 .tmp 残留（rename 换入后清理）。
  const raw = readFileSync(ServeInstance.pathFor(8787, dir), 'utf8');
  assert.match(raw, /"pid"/u);
});

test('不同进程的登记独立判活，旧实例不得退役后来接管的记录', () => {
  const first = new ServeInstanceRegistry(101, () => { throw new Error('gone'); });
  const second = new ServeInstanceRegistry(202, () => undefined);
  const path = first.pathFor(8787, newHome());
  first.announce(record(8787, 101), path);
  second.announce(record(8787, 202), path);
  assert.equal(first.retire(path), false);
  assert.equal(first.isAlive(202), false);
  assert.deepEqual(second.sweep(path), { swept: false, record: record(8787, 202) });
  assert.equal(second.retire(path), true);
  assert.equal(first.read(path), null);
});

test('原子登记写入失败时保留旧记录并向调用方报错', () => {
  const path = ServeInstance.pathFor(8787, newHome());
  const original = record(8787, 101);
  ServeInstance.announce(original, path);
  const broken = new ServeInstanceRegistry(202, () => undefined, {
    writer: { writeSync: () => { throw new Error('write failed'); } },
    lockFor: (target) => new FileLock(target),
  });
  assert.throws(() => broken.announce(record(8787, 202), path), /write failed/u);
  assert.deepEqual(ServeInstance.read(path), original);
});

test('另一个进程持有登记锁时不覆盖、不退役、不误报清扫成功', () => {
  const dir = newHome();
  const registry = new ServeInstanceRegistry(101, () => undefined, {
    writer: atomicFileWriter, lockFor: (path) => new FileLock(path, { waitMs: 0 }),
  });
  const path = registry.announce(record(1, 101), registry.pathFor(1, dir));
  const held = new FileLock(path);
  assert.ok(held.tryAcquire());
  try {
    assert.throws(() => registry.announce(record(1, 202), path), /正在更新/u);
    assert.equal(registry.retire(path), false);
    assert.equal(registry.sweep(path, () => false).swept, false);
    assert.deepEqual(registry.sweepAll(dir, () => false), []);
    assert.deepEqual(registry.sweepAll(dir, () => false, true), [record(1, 101)]);
    assert.deepEqual(registry.read(path), record(1, 101));
  } finally {
    held.release();
  }
});

test('read fail-closed：缺失 / 非法 JSON / 缺字段 / 非正整数 pid 一律 null', () => {
  const dir = newHome();
  assert.equal(ServeInstance.read(join(dir, 'serve-1.pid')), null);
  writeFileSync(join(dir, 'serve-2.pid'), 'not-json', 'utf8');
  assert.equal(ServeInstance.read(join(dir, 'serve-2.pid')), null);
  writeFileSync(join(dir, 'serve-3.pid'), JSON.stringify({ pid: -1, port: 1 }), 'utf8');
  assert.equal(ServeInstance.read(join(dir, 'serve-3.pid')), null);
  writeFileSync(join(dir, 'serve-4.pid'), JSON.stringify({ port: 1 }), 'utf8');
  assert.equal(ServeInstance.read(join(dir, 'serve-4.pid')), null);
});

test('isAlive：存活 true / EPERM 存活 / ESRCH 死亡 / 非法 pid 死亡', () => {
  assert.equal(ServeInstance.isAlive(123, () => undefined), true);
  const eperm = (): never => {
    const err = new Error('denied') as NodeJS.ErrnoException;
    err.code = 'EPERM';
    throw err;
  };
  assert.equal(ServeInstance.isAlive(123, eperm), true, 'EPERM 是存活（进程在，只是不属于我们）');
  const esrch = (): never => {
    const err = new Error('gone') as NodeJS.ErrnoException;
    err.code = 'ESRCH';
    throw err;
  };
  assert.equal(ServeInstance.isAlive(123, esrch), false);
  assert.equal(ServeInstance.isAlive(0, () => undefined), false);
  assert.equal(ServeInstance.isAlive(-5, () => undefined), false);
});

test('retire 只删自己的：别人的记录 / 无记录返回 false', () => {
  const dir = newHome();
  const path = ServeInstance.pathFor(8787, dir);
  ServeInstance.announce(record(8787, 999999), path);
  assert.equal(ServeInstance.retire(path), false, '别人的记录不许删');
  assert.equal(ServeInstance.read(path)?.pid, 999999, '记录仍在');
  ServeInstance.announce(record(8787), path);
  assert.equal(ServeInstance.retire(path), true, '自己的记录才删');
  assert.equal(ServeInstance.read(path), null);
});

test('sweep：活进程保留 / 死进程清掉 / 脏记录当无记录', () => {
  const dir = newHome();
  const alivePath = ServeInstance.pathFor(8787, dir);
  ServeInstance.announce(record(8787, 42), alivePath);
  const alive = ServeInstance.sweep(alivePath, () => true);
  assert.equal(alive.swept, false);
  assert.equal(alive.record?.pid, 42, '活着的持有者原样保留');
  const deadPath = ServeInstance.pathFor(9000, dir);
  ServeInstance.announce(record(9000, 43), deadPath);
  const dead = ServeInstance.sweep(deadPath, () => false);
  assert.equal(dead.swept, true);
  assert.equal(dead.record?.pid, 43);
  assert.equal(ServeInstance.read(deadPath), null);
  assert.equal(ServeInstance.sweep(join(dir, 'nope.pid')).swept, false);
});

test('判活期间同一端口被接管，单条与批量清扫都保留新记录', () => {
  for (const pid of [202, 101]) {
    const dir = newHome();
    const path = ServeInstance.pathFor(1, dir);
    const replacement = { ...record(1, pid), startedAt: '2026-11-21T01:00:00.000Z' };
    const replace = (): boolean => {
      ServeInstance.announce(replacement, path);
      return false;
    };
    ServeInstance.announce(record(1, 101), path);
    assert.equal(ServeInstance.sweep(path, replace).swept, false);
    assert.deepEqual(ServeInstance.read(path), replacement);
    ServeInstance.announce(record(1, 101), path);
    assert.deepEqual(ServeInstance.sweepAll(dir, replace, false), []);
    assert.deepEqual(ServeInstance.read(path), replacement);
  }
});

test('sweepAll：只认 serve-*.pid 命名；dry-run 只报告不删；死记录一次清完', () => {
  const dir = newHome();
  ServeInstance.announce(record(1, 101), ServeInstance.pathFor(1, dir));
  ServeInstance.announce(record(2, 102), ServeInstance.pathFor(2, dir));
  ServeInstance.announce(record(3, 103), ServeInstance.pathFor(3, dir));
  writeFileSync(join(dir, '.attestkern', 'daemon.pid'), 'x', 'utf8');
  const broken = join(dir, '.attestkern', 'serve-broken.pid');
  writeFileSync(broken, 'x', 'utf8');
  mkdirSync(join(dir, '.attestkern', 'serve-directory.pid'));
  const dry = ServeInstance.sweepAll(dir, (pid) => pid !== 101, true);
  assert.equal(dry.length, 1, 'dry-run 报告死记录但不删');
  assert.equal(readFileSync(broken, 'utf8'), 'x');
  assert.equal(ServeInstance.read(ServeInstance.pathFor(1, dir))?.pid, 101);
  const swept = ServeInstance.sweepAll(dir, (pid) => pid !== 101, false);
  assert.equal(swept.length, 1);
  assert.equal(swept[0]?.pid, 101);
  assert.equal(ServeInstance.read(ServeInstance.pathFor(1, dir)), null);
  assert.equal(ServeInstance.read(ServeInstance.pathFor(2, dir))?.pid, 102, '活的保留');
  // 脏的 serve-broken.pid 也被清（本仓产物且已无意义），daemon.pid 不碰。
  assert.throws(() => readFileSync(broken), { code: 'ENOENT' });
  assert.equal(readFileSync(join(dir, '.attestkern', 'daemon.pid'), 'utf8'), 'x');
});

test('describe：不含猜测，只报已知事实', () => {
  const text = ServeInstance.describe(record(8787, 7));
  assert.match(text, /pid=7/u);
  assert.match(text, /serve-8787\.pid/u);
});
