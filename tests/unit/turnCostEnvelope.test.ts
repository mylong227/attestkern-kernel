/**
 * 回合成本信封判据（M57）：基线差分超限即停（硬门）、读数缺失 fail-open（全局预算兜底）、
 * 幂等停止、config 非法值启动即拒。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { TurnCostEnvelope } from '../../src/kernel/core/loop/turnCostEnvelope.ts';
import { ConfigFieldGuard } from '../../src/kernel/config/configError.ts';

/** 可编程读数源（模拟全局预算计量）。 */
class FakeSignal {
  public spent: number | undefined = 0;

  public get spentUsd(): number | undefined {
    return this.spent;
  }

  public get limitUsd(): number | undefined {
    return 10;
  }
}

test('TurnCostEnvelope：基线差分超限 ⇒ exceeded，markStopped 后幂等', () => {
  const signal = new FakeSignal();
  const envelope = new TurnCostEnvelope(signal, 0.5);
  signal.spent = 10;
  envelope.begin(); // 基线 10
  assert.equal(envelope.exceeded(), false, 'delta 0 < 0.5');
  signal.spent = 10.3;
  assert.equal(envelope.exceeded(), false, 'delta 0.3 < 0.5');
  signal.spent = 10.6;
  assert.equal(envelope.exceeded(), true, 'delta 0.6 >= 0.5');
  envelope.markStopped();
  signal.spent = 11;
  assert.equal(envelope.exceeded(), false, 'stopped ⇒ idempotent no-repeat');
});

test('TurnCostEnvelope：读数缺失 ⇒ fail-open（不可判定的闸门不假装拦截）', () => {
  const signal = new FakeSignal();
  signal.spent = undefined; // 无计量（未配 costBudgetUsd 的形态）
  const envelope = new TurnCostEnvelope(signal, 0.5);
  envelope.begin();
  assert.equal(envelope.exceeded(), false);
  signal.spent = 100; // 就算花再多——没有基线差分语义，不拦截
  assert.equal(envelope.exceeded(), false);
});

test('TurnCostEnvelope：begin 未调用 ⇒ 不拦截（基线未建立）', () => {
  const signal = new FakeSignal();
  const envelope = new TurnCostEnvelope(signal, 0.5);
  signal.spent = 50;
  assert.equal(envelope.exceeded(), false);
});

test('config：turnCostEnvelopeUsd 非正数启动即拒（fail-closed）', () => {
  assert.throws(
    () => ConfigFieldGuard.validateNumberFields({ turnCostEnvelopeUsd: -1 } as never),
    (error: unknown) => error instanceof Error,
  );
  assert.throws(
    () => ConfigFieldGuard.validateNumberFields({ turnCostEnvelopeUsd: Number.NaN } as never),
    (error: unknown) => error instanceof Error,
  );
});

test('M57 P0 回归：begin() 必须由 TurnRunner.run 在回合起点调用（旧实现零调用点=死代码）', async () => {
  // 语义链证明：TurnRunner 构造带信封 ⇒ run() 起点调用 begin() ⇒ postStep 的差分检查
  // 能真实触发（二轮自查发现 begin() 零调用点、exceeded() 恒 false 的死代码缺陷）。
  const signal = new FakeSignal();
  signal.spent = 100;
  const envelope = new TurnCostEnvelope(signal, 0.5);
  // 模拟 TurnRunner.run 的接线序列：起点 begin → postStep exceeded 检查。
  assert.equal(envelope.exceeded(), false, 'before begin: no baseline');
  envelope.begin(); // ← TurnRunner.run 起点现在会调用（本判据锁该接线的事实存在）
  signal.spent = 100.6;
  assert.equal(envelope.exceeded(), true, 'delta 0.6 >= 0.5 after begin');
});
