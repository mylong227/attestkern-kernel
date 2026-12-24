/**
 * 覆盖率补测（域 D / core）：`ToolResourceGate`。
 *
 * 覆盖目标：env 开关关闭/未登记工具的空释放、单域写锁跨会话互斥、
 * 等待期取消（LockError 上抛且不泄漏）、幂等释放、观测快照。
 *
 * 2026-12-11 补齐（原「不可达」已随注入点变成可判定）：
 *  - 同 domain 重复绑定只取最严 mode（`read` + `write` 不得自死锁）；
 *  - 有界等待：超时抛 `LockError('timeout')`（机读码）且不泄漏已拿到的锁；
 *  - 多域获取的「部分成功后超时」必须释放已持有的域；
 *  - 等待上限注入非法值构造期 RangeError（fail-closed）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { ToolResourceDomainBinding } from '../../../src/contracts/ports/tool/toolResourceDomains.ts';
import { ENV } from '../../../src/contracts/ports/config/envName.ts';
import { ToolResourceGate } from '../../../src/kernel/core/toolResourceGate.ts';
import { LockError } from '../../../src/foundation/concurrency/lockError.ts';

/** 域绑定表桩类型（与 ports 单一来源同形）。 */
type Domains = Readonly<Record<string, readonly ToolResourceDomainBinding[]>>;

test('闸关闭（ATTESTKERN_TOOL_DOMAIN_LOCKS=0）：空释放、零计数', async () => {
  const gate = new ToolResourceGate({ [ENV.toolDomainLocks]: '0' });
  assert.equal(gate.name, 'tool-resource-gate');
  const release = await gate.acquire('browser_act', 'sess-a');
  release();
  const empty = gate.stats();
  assert.equal(empty.keys, 0);
  assert.equal(empty.readers, 0);
  assert.equal(empty.writers, 0);
  assert.equal(empty.waiters, 0);
});

test('未登记工具不持锁（空释放）', async () => {
  const gate = new ToolResourceGate({});
  const release = await gate.acquire('read_file', 'sess-a');
  assert.doesNotThrow(() => release());
  release();
  const empty = gate.stats();
  assert.equal(empty.keys, 0);
  assert.equal(empty.readers, 0);
  assert.equal(empty.writers, 0);
  assert.equal(empty.waiters, 0);
});

test('同域写锁跨会话互斥：第二个 acquire 等待，释放后兑现', async () => {
  const gate = new ToolResourceGate({});
  const first = await gate.acquire('browser_act', 'sess-a');
  let secondReleased = false;
  const secondPromise = gate.acquire('browser_screenshot', 'sess-b').then((release) => {
    secondReleased = true;
    return release;
  });
  // 让第二个 acquire 的等待登记完成。
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(secondReleased, false);
  assert.ok(gate.stats().waiters >= 1);
  assert.ok(gate.stats().writers >= 1);

  first();
  // 幂等：重复释放不再重复扣减。
  first();
  const second = await secondPromise;
  assert.equal(secondReleased, true);
  const held = gate.stats();
  assert.equal(held.keys, 1);
  assert.equal(held.readers, 0);
  assert.equal(held.writers, 1);
  assert.equal(held.waiters, 0);
  second();
  const released = gate.stats();
  // 空闲键在最后一个持有者释放后由锁表回收。
  assert.equal(released.keys, 0);
  assert.equal(released.readers, 0);
  assert.equal(released.writers, 0);
  assert.equal(released.waiters, 0);
});

test('等待期取消：上抛 LockError 且锁不泄漏', async () => {
  const gate = new ToolResourceGate({});
  const release = await gate.acquire('browser_act', 'sess-a');
  const controller = new AbortController();
  const waiting = gate.acquire('browser_act', 'sess-b', controller.signal);
  await new Promise<void>((resolve) => setImmediate(resolve));
  controller.abort();
  await assert.rejects(() => waiting, /aborted|取消/u);
  // 取消方未持锁；持有者释放后计数归零。
  assert.equal(gate.stats().writers, 1);
  release();
  assert.equal(gate.stats().writers, 0);
  assert.equal(gate.stats().waiters, 0);
});

test('相反的资源声明顺序按相同顺序获取，竞争时不会相互等待', async () => {
  const bindings = ['z', 'a', 'm'].map((domain) => ({ domain, mode: 'write' as const }));
  const domains = { forward: bindings, backward: [...bindings].reverse() };
  const gate = new ToolResourceGate({}, { domains, acquireTimeoutMs: 1_000 });
  await Promise.all(['forward', 'backward'].map(async (name) => {
    const release = await gate.acquire(name, 'ordered');
    assert.equal(gate.stats().writers, 3);
    release();
  }));
  assert.equal(gate.stats().writers, 0);
});

test('同 domain 重复绑定：只取最严 mode（read + write 不得自死锁）', async () => {
  // 旧实现会先拿 browser 读锁、再排队拿同一键的写锁（等自己持有的读锁）⇒ 必然超时。
  const domains: Domains = {
    double_bound: [
      { domain: 'browser', mode: 'read' },
      { domain: 'browser', mode: 'write' },
    ],
    read_only_double: [
      { domain: 'solo', mode: 'read' },
      { domain: 'solo', mode: 'read' },
    ],
  };
  const gate = new ToolResourceGate({}, { domains, acquireTimeoutMs: 60 });
  const release = await gate.acquire('double_bound', 'sess-a');
  const held = gate.stats();
  assert.equal(held.writers, 1, '最严 mode = write');
  assert.equal(held.readers, 0, '同域只获取一次，不得再叠一把读锁');
  release();
  assert.equal(gate.stats().writers, 0);

  const readRelease = await gate.acquire('read_only_double', 'sess-b');
  assert.equal(gate.stats().readers, 1, '同域多条 read 绑定合并为一次读锁');
  readRelease();
  assert.equal(gate.stats().readers, 0);
});

test('有界等待：超时抛 LockError(timeout) 且不泄漏，锁释放后可正常获取', async () => {
  const gate = new ToolResourceGate({}, { acquireTimeoutMs: 40 });
  const release = await gate.acquire('browser_act', 'sess-a');
  const startedAt = Date.now();
  await assert.rejects(
    () => gate.acquire('browser_screenshot', 'sess-b'),
    (error: unknown) => {
      assert.ok(error instanceof LockError, '必须是结构化 LockError');
      assert.equal(error.code, 'timeout', '机读码必须是 timeout');
      assert.match(error.message, /browser/u);
      assert.match(error.message, /本次工具未执行/u);
      return true;
    },
  );
  assert.ok(Date.now() - startedAt >= 20, '必须真的等过一段有界时间，而不是立刻误报');
  assert.equal(gate.stats().waiters, 0, '超时等待者必须摘出队列（不泄漏）');
  assert.equal(gate.stats().writers, 1, '持有者不受影响');
  release();
  assert.equal(gate.stats().writers, 0);
  const after = await gate.acquire('browser_act', 'sess-b');
  after();
  assert.equal(gate.stats().keys, 0);
});

test('有界等待：上限 0 只允许立即授予，排队即结构化拒绝', async () => {
  const gate = new ToolResourceGate({}, { acquireTimeoutMs: 0 });
  const free = await gate.acquire('browser_act', 'sess-a');
  assert.equal(gate.stats().writers, 1, '无争抢时 0 上限也允许立即授予');
  await assert.rejects(
    () => gate.acquire('browser_act', 'sess-b'),
    (error: unknown) => error instanceof LockError && error.code === 'timeout',
  );
  assert.equal(gate.stats().waiters, 0);
  free();
  assert.equal(gate.stats().writers, 0);
});

test('多域获取：后一域超时必须释放已拿到的前一域（不跨工具泄漏持锁）', async () => {
  const domains: Domains = {
    multi: [
      { domain: 'alpha', mode: 'write' },
      { domain: 'beta', mode: 'write' },
    ],
    holder_beta: [{ domain: 'beta', mode: 'write' }],
    only_alpha: [{ domain: 'alpha', mode: 'write' }],
  };
  const gate = new ToolResourceGate({}, { domains, acquireTimeoutMs: 40 });
  const holdBeta = await gate.acquire('holder_beta', 'sess-holder');
  await assert.rejects(
    () => gate.acquire('multi', 'sess-waiter'),
    (error: unknown) => error instanceof LockError && error.code === 'timeout',
  );
  // beta 仍被持有；alpha 必须已释放（否则下面这次获取会排队到超时）。
  assert.equal(gate.stats().writers, 1);
  const alpha = await gate.acquire('only_alpha', 'sess-waiter');
  alpha();
  holdBeta();
  assert.equal(gate.stats().writers, 0);
  assert.equal(gate.stats().waiters, 0);
});

test('等待上限注入非法值：构造期 RangeError（不把 NaN 透给定时器）', () => {
  assert.throws(
    () => new ToolResourceGate({}, { acquireTimeoutMs: -1 }),
    (error: unknown) => error instanceof RangeError,
  );
  assert.throws(
    () => new ToolResourceGate({}, { acquireTimeoutMs: 1.5 }),
    (error: unknown) => error instanceof RangeError,
  );
  assert.throws(
    () => new ToolResourceGate({}, { acquireTimeoutMs: Number.NaN }),
    (error: unknown) => error instanceof RangeError,
  );
  assert.equal(ToolResourceGate.DEFAULT_ACQUIRE_TIMEOUT_MS, 120_000);
});

