/**
 * Wave2 / plugin worker：`PluginWorkerMetrics` 的进程级计数面。
 *
 * 判据口径：纯静态类内存表；覆盖 4 类事件累加、未知插件零值快照、all() 与 reset()。
 */
import assert from 'node:assert/strict';
import { beforeEach, test } from 'vitest';

import { PluginWorkerMetrics } from '../../../../src/kernel/plugin/worker/pluginWorkerMetrics.ts';

beforeEach(() => {
  PluginWorkerMetrics.reset();
});

test('无记录时 snapshot 返回全 0，all() 为空', () => {
  assert.deepEqual(PluginWorkerMetrics.snapshot('ghost'), {
    activations: 0,
    calls: 0,
    failures: 0,
    crashes: 0,
  });
  assert.deepEqual(PluginWorkerMetrics.all(), {});
});

test('record 按类型累加，且不同插件互不串账', () => {
  PluginWorkerMetrics.record('p', 'activation');
  PluginWorkerMetrics.record('p', 'activation');
  PluginWorkerMetrics.record('p', 'call');
  PluginWorkerMetrics.record('p', 'failure');
  PluginWorkerMetrics.record('p', 'crash');
  PluginWorkerMetrics.record('q', 'call');
  assert.deepEqual(PluginWorkerMetrics.snapshot('p'), {
    activations: 2,
    calls: 1,
    failures: 1,
    crashes: 1,
  });
  assert.deepEqual(PluginWorkerMetrics.snapshot('q'), {
    activations: 0,
    calls: 1,
    failures: 0,
    crashes: 0,
  });
  assert.deepEqual(Object.keys(PluginWorkerMetrics.all()).sort(), ['p', 'q']);
});

test('reset 清空全部计数', () => {
  PluginWorkerMetrics.record('p', 'activation');
  PluginWorkerMetrics.reset();
  assert.deepEqual(PluginWorkerMetrics.all(), {});
  assert.deepEqual(PluginWorkerMetrics.snapshot('p'), {
    activations: 0,
    calls: 0,
    failures: 0,
    crashes: 0,
  });
});
