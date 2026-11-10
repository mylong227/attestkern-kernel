/**
 * 任务断言新鲜度判据（2026-11-11 审计 P2）。
 *
 * 此前 `verifyAssertion` 只验签不查时间戳——断言签名永不过期，截获一次即可永久重放。
 * 现缺省 ±5 分钟时间窗：超窗/时间戳非法一律 null（fail-closed，与验签失败同口径）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { Ed25519AgentIdentity } from '../../src/kernel/adapters/identity/ed25519AgentIdentity.ts';

const identity = new Ed25519AgentIdentity({ agentRuntimeId: 'freshness-rt' });

test('断言：新鲜时间戳验证通过（缺省窗内）', () => {
  const now = new Date('2026-11-11T00:00:00.000Z');
  const envelope = identity.signAssertion('task-1');
  // signAssertion 用真实墙钟——这里以「签发时刻≈now」的信封手工构造，保证确定性。
  const payload = `freshness-rt:task-1:${now.toISOString()}`;
  const forged = Buffer.from(JSON.stringify({
    agent_runtime_id: 'freshness-rt',
    task_id: 'task-1',
    timestamp: now.toISOString(),
    signature: identity.sign(payload),
  }), 'utf8').toString('base64url');
  const claims = identity.verifyAssertion(forged, { now });
  assert.ok(claims !== null);
  assert.equal(claims.taskId, 'task-1');
  assert.equal(envelope.length > 0, true, 'signAssertion 仍产出信封（冒烟）');
});

test('断言：超窗拒绝（缺省 5 分钟，双向）', () => {
  const now = new Date('2026-11-11T00:00:00.000Z');
  const build = (timestamp: string): string => Buffer.from(JSON.stringify({
    agent_runtime_id: 'freshness-rt',
    task_id: 'task-2',
    timestamp,
    signature: identity.sign(`freshness-rt:task-2:${timestamp}`),
  }), 'utf8').toString('base64url');
  // 过旧（6 分钟前）
  const stale = build(new Date(now.getTime() - 6 * 60 * 1000).toISOString());
  assert.equal(identity.verifyAssertion(stale, { now }), null);
  // 未来过远（6 分钟后）
  const future = build(new Date(now.getTime() + 6 * 60 * 1000).toISOString());
  assert.equal(identity.verifyAssertion(future, { now }), null);
  // 窗口边缘内（4 分钟前）通过
  const recent = build(new Date(now.getTime() - 4 * 60 * 1000).toISOString());
  assert.ok(identity.verifyAssertion(recent, { now }) !== null);
});

test('断言：非法时间戳 fail-closed；maxAgeMs=0 显式关闭；签名篡改仍拒绝', () => {
  const now = new Date('2026-11-11T00:00:00.000Z');
  const build = (timestamp: string, signature?: string): string => Buffer.from(JSON.stringify({
    agent_runtime_id: 'freshness-rt',
    task_id: 'task-3',
    timestamp,
    signature: signature ?? identity.sign(`freshness-rt:task-3:${timestamp}`),
  }), 'utf8').toString('base64url');
  // 非法时间戳（签名对 `not-a-date` 载荷真实有效）
  assert.equal(identity.verifyAssertion(build('not-a-date'), { now }), null);
  // 超窗但显式关闭新鲜度 → 验签通过（逃生口在案）
  const stale = build(new Date(now.getTime() - 60 * 60 * 1000).toISOString());
  assert.ok(identity.verifyAssertion(stale, { now, maxAgeMs: 0 }) !== null);
  // 签名被改 → null
  const tampered = build(now.toISOString(), identity.sign('other-payload'));
  assert.equal(identity.verifyAssertion(tampered, { now }), null);
});
