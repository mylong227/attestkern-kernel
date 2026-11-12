/**
 * CancellationClassifier（M49 取消语义单一真源）：两类证据任一成立即取消。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { CancelledError } from '../../src/kernel/core/loop/cancelledError.ts';
import { CancellationClassifier } from '../../src/kernel/util/cancellationClassifier.ts';

test('CancellationClassifier：结构化 CancelledError 判为取消（无信号）', () => {
  const error = new CancelledError('user');
  assert.equal(CancellationClassifier.isCancelled(error), true);
  assert.equal(CancellationClassifier.isCancelled(new Error('boom')), false);
  assert.equal(CancellationClassifier.isCancelled(undefined), false);
});

test('CancellationClassifier：信号已中止 + 任意错误 ⇒ 取消（AbortError 形态）', () => {
  const controller = new AbortController();
  controller.abort();
  assert.equal(CancellationClassifier.isCancelled(new Error('This operation was aborted'), controller.signal), true);
  assert.equal(CancellationClassifier.isCancelled(new Error('some transport failure'), controller.signal), true);
});

test('CancellationClassifier：信号未中止 + 非取消错误 ⇒ 不是取消', () => {
  const controller = new AbortController();
  assert.equal(CancellationClassifier.isCancelled(new Error('boom'), controller.signal), false);
  assert.equal(CancellationClassifier.isCancelled(new Error('boom'), undefined), false);
});

test('CancellationClassifier：CancelledError + 未中止信号仍为取消', () => {
  const controller = new AbortController();
  assert.equal(CancellationClassifier.isCancelled(new CancelledError('user'), controller.signal), true);
});
