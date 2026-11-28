import assert from 'node:assert/strict';
import { describe, test } from 'vitest';

import { LoopGuard } from '../../src/kernel/core/loop/loopGuard.ts';
import type { LoopResultObservation } from '../../src/kernel/core/loop/loopGuard.ts';

/** 失败观测便捷构造。 */
const fail = (name: string, args: Record<string, unknown>, output = '文件不存在: x.txt'): LoopResultObservation => ({
  name,
  ok: false,
  output,
  arguments: args,
});
const ok = (name: string, output = 'ok'): LoopResultObservation => ({ name, ok: true, output });
const call = (name: string, args: Record<string, unknown>) => ({ name, arguments: args });

// 说明：隔离被测检测器（maxExactRepeats/cycleWindow 关闭）——同调用第 3 次必触发
// exact-repeat（先于 failure-streak），与被测语义无关。
describe('LoopGuard：failure-streak 断路（R33 快准收敛）', () => {
  test('同一调用连续失败 2 次 ⇒ nudge failure-streak；连续 3 次升级 abort（nudgeLimit=2）', () => {
    const guard = new LoopGuard({ failureStreakLimit: 2, maxExactRepeats: 0, cycleWindow: 0 });
    const args = { path: 'x.txt' };
    const first = guard.observe({ toolCalls: [call('read_file', args)], results: [fail('read_file', args)] });
    assert.equal(first.kind, 'allow', '首次失败是合法重试，不断路');
    const second = guard.observe({ toolCalls: [call('read_file', args)], results: [fail('read_file', args)] });
    assert.equal(second.kind, 'nudge');
    assert.equal(second.violation, 'failure-streak');
    assert.match(second.message, /失败断路/u);
    const third = guard.observe({ toolCalls: [call('read_file', args)], results: [fail('read_file', args)] });
    assert.equal(third.kind, 'abort');
    assert.equal(third.violation, 'failure-streak');
  });

  test('改参数 = 合法改道：失败键变化重新计数，不断路', () => {
    const guard = new LoopGuard({ failureStreakLimit: 2, maxExactRepeats: 0, cycleWindow: 0 });
    const a1 = guard.observe({ toolCalls: [call('read_file', { path: 'a.txt' })], results: [fail('read_file', { path: 'a.txt' })] });
    assert.equal(a1.kind, 'allow');
    const a2 = guard.observe({
      toolCalls: [call('read_file', { path: 'b.txt' })],
      results: [fail('read_file', { path: 'b.txt' }, '文件不存在: b.txt')],
    });
    assert.equal(a2.kind, 'allow', '换路径失败是新失败，重新计数');
  });

  test('成功结果清零失败计数', () => {
    const guard = new LoopGuard({ failureStreakLimit: 2, maxExactRepeats: 0, cycleWindow: 0 });
    const args = { path: 'x.txt' };
    guard.observe({ toolCalls: [call('read_file', args)], results: [fail('read_file', args)] });
    const healthy = guard.observe({ toolCalls: [call('read_file', args)], results: [ok('read_file')] });
    assert.equal(healthy.kind, 'allow');
    const again = guard.observe({ toolCalls: [call('read_file', args)], results: [fail('read_file', args)] });
    assert.equal(again.kind, 'allow', '成功清零后首败不断路');
  });

  test('无 arguments 的失败观测不参与（旧观测面零行为变更）', () => {
    const guard = new LoopGuard({ failureStreakLimit: 2, maxExactRepeats: 0, cycleWindow: 0 });
    const noArgs: LoopResultObservation = { name: 'read_file', ok: false, output: 'x' };
    const r1 = guard.observe({ toolCalls: [call('read_file', {})], results: [noArgs] });
    const r2 = guard.observe({ toolCalls: [call('read_file', {})], results: [noArgs] });
    assert.equal(r1.kind, 'allow');
    assert.equal(r2.kind, 'allow');
  });

  test('failureStreakLimit: 0 = 关闭', () => {
    const guard = new LoopGuard({ failureStreakLimit: 0, maxExactRepeats: 0, cycleWindow: 0 });
    const args = { path: 'x.txt' };
    const r1 = guard.observe({ toolCalls: [call('read_file', args)], results: [fail('read_file', args)] });
    const r2 = guard.observe({ toolCalls: [call('read_file', args)], results: [fail('read_file', args)] });
    const r3 = guard.observe({ toolCalls: [call('read_file', args)], results: [fail('read_file', args)] });
    assert.equal(r1.kind, 'allow');
    assert.equal(r2.kind, 'allow');
    assert.equal(r3.kind, 'allow');
  });
});
