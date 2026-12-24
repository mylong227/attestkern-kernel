import assert from 'node:assert/strict';
import { test } from 'vitest';

import { PluginWorkerMetrics } from '../../../../src/kernel/plugin/worker/pluginWorkerMetrics.ts';
import { PluginWorkerCounters } from '../../../../src/kernel/plugin/worker/pluginWorkerCounters.ts';

test('无记录时 snapshot 返回全 0，all() 为空', () => {
  const metrics = new PluginWorkerCounters();
  assert.deepEqual(metrics.snapshot('ghost'), {
    activations: 0,
    calls: 0,
    failures: 0,
    crashes: 0,
  });
  assert.deepEqual(metrics.all(), {});
});

test('record 按类型累加，且不同插件互不串账', () => {
  const metrics = new PluginWorkerCounters();
  metrics.record('p', 'activation');
  metrics.record('p', 'activation');
  metrics.record('p', 'call');
  metrics.record('p', 'failure');
  metrics.record('p', 'crash');
  metrics.record('q', 'call');
  assert.deepEqual(metrics.snapshot('p'), {
    activations: 2,
    calls: 1,
    failures: 1,
    crashes: 1,
  });
  assert.deepEqual(metrics.snapshot('q'), {
    activations: 0,
    calls: 1,
    failures: 0,
    crashes: 0,
  });
  assert.deepEqual(Object.keys(metrics.all()).sort(), ['p', 'q']);
});

test('清空本实例不影响其他实例，快照不随下一次记账改变', () => {
  const metrics = new PluginWorkerCounters();
  const other = new PluginWorkerCounters();
  metrics.record('p', 'activation');
  other.record('p', 'activation');
  const before = metrics.snapshot('p');
  metrics.record('p', 'activation');
  metrics.clear();
  assert.deepEqual(metrics.all(), {});
  assert.equal(metrics.snapshot('p').activations, 0);
  assert.equal(before.activations, 1);
  assert.equal(other.snapshot('p').activations, 1);
});

test('旧诊断入口仍按插件汇总，独立计数不影响诊断值', () => {
  const name = 'legacy-diagnostics';
  const before = PluginWorkerMetrics.snapshot(name).calls;
  PluginWorkerMetrics.record(name, 'call');
  new PluginWorkerCounters().record(name, 'call');
  assert.equal(PluginWorkerMetrics.all()[name]?.calls, before + 1);
});
