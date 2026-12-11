/**
 * 覆盖率补测（域 D / core）：`ToolResourceGate`。
 *
 * 覆盖目标：env 开关关闭/未登记工具的空释放、单域写锁跨会话互斥、
 * 等待期取消（LockError 上抛且不泄漏）、幂等释放、观测快照。
 *
 * 已知不可达：`acquire` 的多域排序与「部分获取后回滚」分支——当前绑定表里
 * 没有任何工具声明 ≥2 个域（`TOOL_RESOURCE_DOMAINS` 只登记 browser 单域）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ENV } from '../../../src/kernel/config/kernelEnv.ts';
import { ToolResourceGate } from '../../../src/kernel/core/toolResourceGate.ts';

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
