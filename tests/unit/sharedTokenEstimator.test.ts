/**
 * 单元测试：TokenEstimator 单例共享（M8-P2，调研底稿 history/RESEARCH-2026-11.md）。
 *
 * 契约：压缩器与容量分解器共享**同一个** TokenEstimator——两套并行缓存栈（per-message
 * WeakMap + 512-LRU ×2）合一，长会话不再为同一批消息白滞留一份转录体积的记账缓存。
 * 接线在 `StepRunner` 构造器（注入 `deps.compactor.estimatorOf()`）；本文件钉住共享
 * 机制本身的两条不变量。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ContextCompactor } from '../../src/kernel/context/compaction/contextCompactor.ts';
import { TokenEstimator } from '../../src/foundation/tokenEstimator.ts';

test('m8-memory-multipliers: estimatorOf 恒返回同一实例（共享栈的前提）', () => {
  const compactor = new ContextCompactor({ maxTokens: 8000, keepRecent: 6 });
  const estimator = compactor.estimatorOf();
  assert.ok(estimator instanceof TokenEstimator);
  assert.equal(compactor.estimatorOf(), estimator);
});

test('m8-memory-multipliers: 原生下沉作用于共享实例（单一事实源，不产生第二套口径）', () => {
  const compactor = new ContextCompactor({ maxTokens: 8000, keepRecent: 6 });
  compactor.setNativeEstimator(() => 7);
  // native 路径短路（estimateMessages 首查 nativeEstimator）——断言注入确实落在共享实例上。
  assert.equal(compactor.estimatorOf().estimateMessages([{ content: 'ignored' }]), 7);
});
