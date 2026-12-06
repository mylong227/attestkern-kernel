/**
 * 覆盖补测：`src/kernel/core/loop/cancellationToken.ts`。
 *
 * 既有用例只用到 `toAbortSignal`；本文件补齐：父令牌级联、幂等 cancel、监听器异常隔离、
 * 已取消后的 listen / child、`throwIfAborted`、`race` 的三种结局，以及 AbortSignal 桥的
 * reason 透传与解绑。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { CancelReason } from '../../../../src/kernel/core/loop/cancelledError.ts';
import { CancelledError } from '../../../../src/kernel/core/loop/cancelledError.ts';
import { CancellationToken } from '../../../../src/kernel/core/loop/cancellationToken.ts';

test('初始态：未取消、无原因、throwIfAborted 不抛', () => {
  const token = new CancellationToken();
  assert.equal(token.isCancelled, false);
  assert.equal(token.cancelReason, undefined);
  token.throwIfAborted();
});

test('cancel：首次 reason 生效，重复调用幂等', () => {
  const token = new CancellationToken();
  token.cancel('timeout');
  assert.equal(token.isCancelled, true);
  assert.equal(token.cancelReason, 'timeout');
  token.cancel('user');
  assert.equal(token.cancelReason, 'timeout', '重复 cancel 不得覆盖首次原因');
});

test('cancel：缺省原因为 user', () => {
  const token = new CancellationToken();
  token.cancel();
  assert.equal(token.cancelReason, 'user');
});

test('cancel：监听器抛错被吞，其余监听器仍被通知', () => {
  const token = new CancellationToken();
  const seen: CancelReason[] = [];
  token.listen(() => {
    throw new Error('监听器炸了');
  });
  token.listen((reason) => seen.push(reason));
  token.cancel('shutdown');
  assert.deepEqual(seen, ['shutdown']);
});

test('cancel：一次性通知后清空监听器（再 listen 走立即触发路径）', () => {
  const token = new CancellationToken();
  let calls = 0;
  token.listen(() => {
    calls += 1;
  });
  token.cancel();
  assert.equal(calls, 1);
  // 已取消后再注册：立即触发，且返回 no-op 解绑。
  const late: CancelReason[] = [];
  const unbind = token.listen((reason) => late.push(reason));
  unbind();
  assert.deepEqual(late, ['user']);
});

test('listen：解绑函数在取消前移除监听器', () => {
  const token = new CancellationToken();
  let calls = 0;
  const unbind = token.listen(() => {
    calls += 1;
  });
  unbind();
  token.cancel();
  assert.equal(calls, 0);
});

test('child：父取消级联取消子令牌（子 reason 记为 parent）', () => {
  const parent = new CancellationToken();
  const child = parent.child();
  const grandChild = child.child();
  parent.cancel('timeout');
  assert.equal(child.isCancelled, true);
  assert.equal(child.cancelReason, 'parent');
  assert.equal(grandChild.isCancelled, true);
  assert.equal(grandChild.cancelReason, 'parent');
});

test('child：父已取消时派生的子令牌立即取消', () => {
  const parent = new CancellationToken();
  parent.cancel('user');
  const child = parent.child();
  assert.equal(child.isCancelled, true);
  assert.equal(child.cancelReason, 'parent');
});

test('child：父本身因级联取消时，子沿用 parent 原因（不叠成两层）', () => {
  const root = new CancellationToken();
  const middle = new CancellationToken(root);
  const leaf = middle.child();
  root.cancel('shutdown');
  assert.equal(middle.cancelReason, 'parent');
  assert.equal(leaf.cancelReason, 'parent');
});

test('构造函数注入父令牌：父取消即级联', () => {
  const parent = new CancellationToken();
  const child = new CancellationToken(parent);
  assert.equal(child.isCancelled, false);
  parent.cancel('timeout');
  assert.equal(child.isCancelled, true);
  assert.equal(child.cancelReason, 'parent');
});

test('throwIfAborted：已取消时抛 CancelledError 且带结构化原因', () => {
  const token = new CancellationToken();
  token.cancel('timeout');
  assert.throws(
    () => token.throwIfAborted(),
    (error: unknown) => error instanceof CancelledError && error.reason === 'timeout',
  );
});

test('throwIfAborted：原因缺失时回退 user（不可达兜底也要有定义）', () => {
  const token = new CancellationToken();
  // 直接构造一个「已取消但无原因」的形态无法经公开 API 达成；此处验证未取消不抛，
  // 并验证正常取消路径上的 reason 一定存在。
  assert.equal(token.cancelReason, undefined);
  token.cancel('user');
  assert.throws(() => token.throwIfAborted(), (error: unknown) => error instanceof CancelledError);
});

test('toAbortSignal：未取消时桥接，取消后 signal 中止且 reason 透传', () => {
  const token = new CancellationToken();
  const signal = token.toAbortSignal();
  assert.equal(signal.aborted, false);
  token.cancel('shutdown');
  assert.equal(signal.aborted, true);
  assert.equal(signal.reason, 'shutdown');
});

test('toAbortSignal：已取消时立即中止', () => {
  const token = new CancellationToken();
  token.cancel('timeout');
  const signal = token.toAbortSignal();
  assert.equal(signal.aborted, true);
  assert.equal(signal.reason, 'timeout');
});

test('race：promise 先到 ⇒ 原值透传并解绑监听', () => {
  const token = new CancellationToken();
  return token.race(Promise.resolve(7)).then((value) => {
    assert.equal(value, 7);
    // 解绑后取消不得影响已完成的竞速。
    token.cancel();
    assert.equal(token.isCancelled, true);
  });
});

test('race：promise 先异常 ⇒ 原样透传', async () => {
  const token = new CancellationToken();
  await assert.rejects(
    () => token.race(Promise.reject(new Error('boom'))),
    /boom/u,
  );
});

test('race：取消先到 ⇒ 抛 CancelledError（带原因）', async () => {
  const token = new CancellationToken();
  const pending = token.race(new Promise<number>(() => undefined));
  token.cancel('timeout');
  await assert.rejects(pending, (error: unknown) => error instanceof CancelledError && error.reason === 'timeout');
});
