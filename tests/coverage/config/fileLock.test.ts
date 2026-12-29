/**
 * 域 B 覆盖补测：跨进程租约锁 `FileLock`（`util/concurrency/fileLock.ts`）。
 *
 * 三条不变量（文件头注释承诺的）逐条钉住：
 * ① 原子获取：`mkdir` 失败即已被占用；
 * ② 过期接管：`rename` 锁目录（只有一个接管者成功）+ fencing token 单调递增；
 * ③ 被抢锁后必须能察觉：`guard()` 抛 `LockCompromisedError`，`release()` 不得删别人的锁。
 *
 * 隔离：锁目录都在 `attestkern-cov-b-` 临时根下；等待/租约参数全部显式注入（不依赖真实 5s 租约）。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'vitest';

import { FileLock } from '../../../src/kernel/util/concurrency/fileLock.ts';
import { LockCompromisedError } from '../../../src/kernel/util/concurrency/lockCompromisedError.ts';

/** 每个用例独立的临时根（`attestkern-cov-b-` 前缀）。 */
let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'attestkern-cov-b-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** 被保护的目标文件路径（锁目录取 `<target>.lock`）。 */
const targetOf = (): string => join(root, 'state.json');

/** 锁目录下的 owner.json。 */
const ownerFileOf = (target: string): string => join(`${target}.lock`, 'owner.json');

/** 手工造一个持有者（用于模拟「持有者崩了」与「锁被抢走」）。 */
const plantOwner = (target: string, owner: Record<string, unknown>): void => {
  mkdirSync(`${target}.lock`, { recursive: true });
  writeFileSync(ownerFileOf(target), JSON.stringify(owner), 'utf8');
};

test('FileLock：获取后 holder 可读、token 单调递增，释放后锁目录消失', () => {
  const target = targetOf();
  const lock = new FileLock(target, { leaseMs: 5_000, waitMs: 100, sliceMs: 1 });
  assert.equal(lock.holder(), undefined, '未持有时无持有者信息');
  assert.equal(lock.leaseMsOf(), 5_000);
  assert.equal(lock.waitMsOf(), 100);

  assert.equal(lock.tryAcquire(), true);
  const holder = lock.holder();
  assert.equal(holder?.token, 1, '首次获取 token = 水位 0 + 1');
  assert.equal(holder?.pid, process.pid);
  assert.equal(typeof holder?.host, 'string');

  lock.release();
  assert.equal(existsSync(`${target}.lock`), false);
  assert.equal(lock.holder(), undefined);

  const again = new FileLock(target);
  assert.equal(again.tryAcquire(), true);
  assert.equal(again.holder()?.token, 2, '水位文件在锁目录之外，释放后仍单调递增');
  again.release();
});

test('FileLock：未过期时他人抢不到；过期后原子接管 + token 抬升', () => {
  const target = targetOf();
  plantOwner(target, { token: 7, pid: 1, host: 'other', at: Date.now() });

  const live = new FileLock(target, { leaseMs: 60_000 });
  assert.equal(live.tryAcquire(), false, '活锁不得被抢');

  plantOwner(target, { token: 7, pid: 1, host: 'other', at: Date.now() - 60_000 });
  const stale = new FileLock(target, { leaseMs: 1_000 });
  assert.equal(stale.tryAcquire(), true, '过期锁必须能被接管（否则后续写入永久卡死）');
  assert.equal(stale.holder()?.token, 8, '令牌必须超过被接管者（fencing）');
  stale.release();
});

test('FileLock：只有锁目录、没有 owner.json 时按目录 mtime 判过期（保守不抢活锁）', () => {
  const target = targetOf();
  mkdirSync(`${target}.lock`, { recursive: true });
  const fresh = new FileLock(target, { leaseMs: 60_000 });
  assert.equal(fresh.tryAcquire(), false, '刚 mkdir 还没写 owner 的窗口不能被当成陈旧锁');

  // 显式回拨目录 mtime：不依赖「新建目录后经过多久」的时钟假设（NTFS 的 mtime 可能略晚于
  // Date.now()，靠真实等待会把 `Date.now() - mtime > leaseMs` 卡在边界上）。
  const aged = new Date(Date.now() - 120_000);
  utimesSync(`${target}.lock`, aged, aged);
  const stale = new FileLock(target, { leaseMs: 1_000 });
  assert.equal(stale.tryAcquire(), true);
  stale.release();
});

test('FileLock：owner.json 损坏时 holder 为空、且按目录 mtime 兜底判过期', () => {
  const target = targetOf();
  mkdirSync(`${target}.lock`, { recursive: true });
  writeFileSync(ownerFileOf(target), '{ not json', 'utf8');
  const lock = new FileLock(target, { leaseMs: 60_000 });
  assert.equal(lock.holder(), undefined);
  assert.equal(lock.tryAcquire(), false);
});

test('FileLock.withLock：临界区拿到 guard，成功返回 true 并自动释放', () => {
  const target = targetOf();
  const lock = new FileLock(target, { waitMs: 50, sliceMs: 1 });
  let guarded = 0;
  const ran = lock.withLock((guard) => {
    guard();
    guarded += 1;
  });
  assert.equal(ran, true);
  assert.equal(guarded, 1);
  assert.equal(existsSync(`${target}.lock`), false);
});

test('FileLock.withLock：抢不到时在 waitMs 内有界自旋后返回 false（不抛错，调用方降级）', () => {
  const target = targetOf();
  const holder = new FileLock(target);
  assert.equal(holder.tryAcquire(), true);
  try {
    // waitMs 取宽一些：Windows 上单次 fs 调用可能就超过几毫秒，太窄会永远进不到自旋体
    const contender = new FileLock(target, { waitMs: 80, sliceMs: 1 });
    let ran = false;
    assert.equal(
      contender.withLock(() => {
        ran = true;
      }),
      false,
    );
    assert.equal(ran, false, '抢不到锁绝不能进临界区');
  } finally {
    holder.release();
  }
});

test('FileLock：锁被接管后 guard 抛 LockCompromisedError（放弃写入，不覆盖别人）', () => {
  const target = targetOf();
  const lock = new FileLock(target, { waitMs: 50, sliceMs: 1 });
  assert.equal(
    lock.withLock((guard) => {
      // 模拟「锁被别人接管」：磁盘上的 token 换成别人的
      writeFileSync(ownerFileOf(target), JSON.stringify({ token: 999, pid: 2, host: 'thief', at: Date.now() }));
      assert.throws(guard, LockCompromisedError);
    }),
    true,
  );
});

test('FileLock：release 只删自己的锁；从未持有/已被接管时绝不删磁盘上的锁', () => {
  const target = targetOf();
  const holder = new FileLock(target);
  assert.equal(holder.tryAcquire(), true);

  const neverHeld = new FileLock(target);
  neverHeld.release();
  assert.equal(existsSync(`${target}.lock`), true, 'release 幂等，但不得删别人的临界区');

  const takenOver = new FileLock(target);
  plantOwner(target, { token: 999, pid: 2, host: 'thief', at: Date.now() });
  // 该实例 local token 仍为 1，磁盘为 999 ⇒ 只放弃本地 token，不删锁
  takenOver.release();
  assert.equal(existsSync(`${target}.lock`), true);
  holder.release();
});

test('FileLock.renew：持有中续租成功；被接管后返回 false 且拒绝写入', () => {
  const target = targetOf();
  const lock = new FileLock(target);
  assert.equal(lock.renew(), false, '未持有时续租无意义');

  assert.equal(lock.tryAcquire(), true);
  assert.equal(lock.renew(), true);
  assert.equal(existsSync(`${target}.lock/lease.1`), true, '续租写 token 专属文件，不动 owner.json');

  writeFileSync(ownerFileOf(target), JSON.stringify({ token: 5, pid: 2, host: 'thief', at: Date.now() }));
  assert.equal(lock.renew(), false);
  assert.throws(() => lock.assertHeld(), LockCompromisedError);
});

test('FileLock：水位 token 损坏/为负/缺字段时按 0 兜底（不因水位坏掉而卡死）', () => {
  const target = targetOf();
  writeFileSync(`${target}.lock.token`, '-5\n', 'utf8');
  const negative = new FileLock(target);
  assert.equal(negative.tryAcquire(), true);
  assert.equal(negative.holder()?.token, 1, '负水位按 0 处理');
  negative.release();

  const second = targetOf();
  plantOwner(second, { token: 1 });
  const malformed = new FileLock(second, { leaseMs: 60_000 });
  assert.equal(malformed.holder(), undefined, 'owner.json 缺 at 视为损坏');
});

test('FileLock：自定义 lockDir 的父目录自动创建（首个写者不被误判为占用）', () => {
  const target = targetOf();
  const custom = join(root, 'locks', 'deep', 'hash.lock');
  const lock = new FileLock(target, { lockDir: custom });
  assert.equal(lock.tryAcquire(), true);
  assert.equal(readFileSync(`${custom}/owner.json`, 'utf8').includes('"token"'), true);
  lock.release();
  assert.equal(existsSync(custom), false);
});

test('FileLock：锁目录不可创建（父路径是文件）时抛出真实错误，不伪装成「被占用」', () => {
  const target = targetOf();
  const blocker = join(root, 'blocker');
  writeFileSync(blocker, 'file, not a dir', 'utf8');
  const lock = new FileLock(target, { lockDir: join(blocker, 'nested', 'x.lock') });
  assert.throws(() => lock.tryAcquire());
});

test('FileLock：owner.json 字段类型不对时 holder 给出保守默认（pid=0 / host=""）', () => {
  const target = targetOf();
  plantOwner(target, { token: 3, at: Date.now(), pid: 'not-a-number', host: 42 });
  const lock = new FileLock(target, { leaseMs: 60_000 });
  assert.deepEqual(lock.holder(), { token: 3, at: lock.holder()?.at, pid: 0, host: '' });
});

test('FileLock：水位文件不可写时拒绝进入临界区，修复后可以重新获取', () => {
  const target = targetOf();
  mkdirSync(`${target}.lock.token`, { recursive: true });
  const lock = new FileLock(target, { waitMs: 0 });
  assert.equal(lock.withLock(() => assert.fail('未保存水位不能写入')), false);
  assert.equal(lock.holder(), undefined);
  assert.throws(() => lock.assertHeld(), LockCompromisedError);
  rmSync(`${target}.lock.token`, { recursive: true });
  assert.equal(lock.tryAcquire(), true);
  lock.assertHeld();
  lock.release();
});

test('FileLock：接管时无法保存水位，拒绝写入且恢复后可重新登记', () => {
  const target = targetOf();
  plantOwner(target, { token: 9, pid: 1, host: 'old', at: Date.now() - 60_000 });
  mkdirSync(`${target}.lock.token`);
  const lock = new FileLock(target);
  assert.equal(lock.tryAcquire(), false);
  assert.throws(() => lock.assertHeld(), LockCompromisedError);
  rmSync(`${target}.lock.token`, { recursive: true });
  assert.ok(lock.tryAcquire());
  lock.assertHeld();
  lock.release();
});

test('FileLock：接管后水位丢失导致序号复用，原持有者不能写、续租或释放新锁', () => {
  const target = targetOf();
  const old = new FileLock(target);
  assert.ok(old.tryAcquire());
  const owner = old.holder();
  assert.ok(owner);
  plantOwner(target, { ...owner, at: Date.now() - 60_000 });
  const next = new FileLock(target);
  assert.ok(next.tryAcquire());
  next.release();
  rmSync(`${target}.lock.token`);
  const active = new FileLock(target);
  assert.ok(active.tryAcquire());
  assert.equal(active.holder()?.token, owner.token);
  assert.throws(() => old.assertHeld(), LockCompromisedError);
  old.release();
  active.assertHeld();
  assert.equal(old.renew(), false);
  active.release();
});

test('FileLock：续租写失败 ⇒ 立即放弃持有（guard 拒绝后续写入）', () => {
  const target = targetOf();
  const lock = new FileLock(target);
  assert.equal(lock.tryAcquire(), true);
  mkdirSync(`${target}.lock/lease.1`, { recursive: true });
  assert.equal(lock.renew(), false, '续租写不进去必须如实失败，心跳据此停止');
  assert.throws(() => lock.assertHeld(), LockCompromisedError, '无法续租即不得再写');
  lock.release();
});
