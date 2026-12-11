/**
 * 覆盖率补测（域 D / supervisor）：`SupervisorKernel`。
 *
 * 覆盖目标：FDIR 状态机的全部分支——样本不足只降 degraded、失败率越线进 safe、
 * 连续失败直升 locked、双向自动回落、`attemptRecovery` 逐级回升、
 * `intercept` 三档否决面、订阅去重/上限、审计 sink 落链与 `toSet` 两种入参形态。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { AuditEvent } from '../../../src/contracts/ports/server/auditEvent.ts';
import type { AuditSinkLike } from '../../../src/contracts/ports/runtime/supervisor/auditSinkLike.ts';
import { SupervisorKernel } from '../../../src/kernel/supervisor/supervisorKernel.ts';

/** 记录写入的审计 sink（验证健康向量入链）。 */
class RecordingAuditSink implements AuditSinkLike {
  public readonly entries: AuditEvent[] = [];

  public record(entry: AuditEvent): number {
    this.entries.push(entry);
    return this.entries.length;
  }
}

test('默认阈值：样本不足只按危险工具降 degraded，不做失败率判定', () => {
  const kernel = new SupervisorKernel({ hazardousTools: ['apply_patch'] });
  // 非危险工具 1 次失败（1/1=100%）不得推进模式。
  kernel.report('read_file', 'failure', 'boom');
  assert.equal(kernel.mode(), 'nominal');
  // 危险工具 1 次失败 ⇒ degraded（degraded 不拦任何工具）。
  kernel.report('apply_patch', 'failure', 'patch context mismatch');
  assert.equal(kernel.mode(), 'degraded');
  assert.equal(kernel.intercept('apply_patch'), undefined);
  const snapshot = kernel.snapshot();
  const entry = snapshot.entries.find((item) => item.tool === 'apply_patch');
  assert.equal(entry?.failures, 1);
  assert.equal(entry?.successes, 0);
  assert.equal(entry?.health, 0);
  assert.equal(entry?.lastError, 'patch context mismatch');
});

test('失败率越线：degraded（≥0.25）→ safe（≥0.5）→ locked（连续失败）', () => {
  const kernel = new SupervisorKernel({
    hazardousTools: new Set(['shell']),
    windowSize: 8,
  });
  // 4 次样本 1 失败 = 0.25 ⇒ degraded。
  kernel.report('read_file', 'success');
  kernel.report('read_file', 'success');
  kernel.report('read_file', 'success');
  kernel.report('read_file', 'failure');
  assert.equal(kernel.mode(), 'degraded');

  // 同窗口再失败 1 次：2/5 = 0.4 仍 degraded。
  kernel.report('read_file', 'failure');
  assert.equal(kernel.mode(), 'degraded');

  // 3/6 = 0.5 ⇒ safe，危险工具被拦。
  kernel.report('read_file', 'failure');
  assert.equal(kernel.mode(), 'safe');
  assert.match(kernel.intercept('shell') ?? '', /safe/u);
  assert.equal(kernel.intercept('read_file'), undefined);

  // 连续失败达 5 ⇒ locked。
  kernel.report('read_file', 'failure');
  kernel.report('read_file', 'failure');
  kernel.report('read_file', 'failure');
  assert.equal(kernel.mode(), 'locked');
  assert.match(kernel.intercept('shell') ?? '', /locked/u);
  // locked 下非危险工具交由后续门禁。
  assert.equal(kernel.intercept('read_file'), undefined);
});

test('双向回落：健康窗口恢复后 evaluate 自动放松到 nominal', () => {
  const kernel = new SupervisorKernel({
    windowSize: 2,
    minSamples: 1,
    hazardousTools: ['shell'],
  });
  kernel.report('shell', 'failure');
  assert.equal(kernel.mode(), 'safe');
  // 窗口只有 2 条：连续两次成功会把失败挤出窗口 ⇒ 自动回落。
  kernel.report('shell', 'success');
  kernel.report('shell', 'success');
  assert.equal(kernel.mode(), 'nominal');
});

test('attemptRecovery：nominal 不变；越线保持；健康时逐级回升', () => {
  const healthy = new SupervisorKernel({ minSamples: 4 });
  assert.equal(healthy.attemptRecovery(), 'nominal');

  const kernel = new SupervisorKernel({ minSamples: 2, hazardousTools: ['shell'] });
  kernel.report('shell', 'failure');
  kernel.report('shell', 'failure');
  assert.equal(kernel.mode(), 'safe');
  // 失败率 100% 越 safe 线 ⇒ 拒绝恢复（fail-closed 偏严）。
  assert.equal(kernel.attemptRecovery(), 'safe');

  // 连续失败达锁定线同样拒绝恢复。
  const locked = new SupervisorKernel({ minSamples: 1, lockAfterConsecutiveFailures: 1 });
  locked.report('any', 'failure');
  assert.equal(locked.mode(), 'locked');
  assert.equal(locked.attemptRecovery(), 'locked');

  // 健康后 locked → safe → degraded → nominal 逐级回升。
  const ladder = new SupervisorKernel({
    minSamples: 4,
    lockAfterConsecutiveFailures: 2,
    windowSize: 4,
  });
  ladder.report('t', 'success');
  ladder.report('t', 'failure');
  ladder.report('t', 'failure');
  assert.equal(ladder.mode(), 'locked');
  ladder.report('t', 'success');
  // 窗口 4 内当前无连续失败；失败率 2/4=0.5 ≥ safeThreshold(默认 0.5) ⇒ evaluate 仍锁 safe。
  assert.equal(ladder.mode(), 'safe');
  assert.equal(ladder.attemptRecovery(), 'degraded');
  assert.equal(ladder.attemptRecovery(), 'nominal');
});

test('onTransition：同一回调去重、订阅上限 64、转移广播快照', () => {
  const kernel = new SupervisorKernel({ minSamples: 1, hazardousTools: ['shell'] });
  const seen: string[] = [];
  const cb = (from: string, to: string): void => {
    seen.push(`${from}->${to}`);
  };
  kernel.onTransition(cb);
  kernel.onTransition(cb); // 去重后仍只有一份。
  kernel.report('shell', 'failure');
  assert.deepEqual(seen, ['nominal->safe']);

  // 塞满上限：64 个不同订阅者，最旧被淘汰。
  const counter = { calls: 0 };
  for (let index = 0; index < 70; index += 1) {
    kernel.onTransition(() => {
      counter.calls += 1;
    });
  }
  const before = counter.calls;
  kernel.report('shell', 'success');
  kernel.report('shell', 'success');
  // 每次转移最多 64 个订阅者被调用（上限生效，不是 71）。
  assert.ok(counter.calls - before <= 64);
  assert.ok(counter.calls > before);
});

test('审计 sink：每次模式转移把健康向量写入哈希链', () => {
  const sink = new RecordingAuditSink();
  const kernel = new SupervisorKernel({
    minSamples: 1,
    hazardousTools: ['shell'],
    audit: sink,
    sessionId: 'sess-audit',
  });
  kernel.report('shell', 'failure');
  assert.equal(sink.entries.length, 1);
  assert.equal(sink.entries[0]?.type, 'supervisor.transition');
  assert.equal(sink.entries[0]?.sessionId, 'sess-audit');
  const detail = sink.entries[0]?.detail as { from: string; to: string; health: unknown[] };
  assert.equal(detail.from, 'nominal');
  assert.equal(detail.to, 'safe');
  assert.equal(detail.health.length, 1);
});

test('构造容忍非法阈值：windowSize≥1、lockAfter≥1、minSamples≥1', () => {
  // lockAfter=0 收敛到 1：单次失败即锁定。
  const lockClamped = new SupervisorKernel({
    lockAfterConsecutiveFailures: 0,
    minSamples: 10,
  });
  lockClamped.report('t', 'failure');
  assert.equal(lockClamped.mode(), 'locked');

  // windowSize=0 收敛到 1：新样本把旧样本挤出窗口。
  const windowClamped = new SupervisorKernel({ windowSize: 0, minSamples: 10 });
  windowClamped.report('t', 'failure');
  windowClamped.report('t', 'success');
  assert.equal(windowClamped.snapshot().entries[0]?.failures, 0);
  assert.equal(windowClamped.snapshot().entries[0]?.successes, 1);

  // minSamples=0 收敛到 1：单次失败 1/1=100% ⇒ safe。
  const sampleClamped = new SupervisorKernel({ minSamples: 0, hazardousTools: [] });
  sampleClamped.report('t', 'failure');
  assert.equal(sampleClamped.mode(), 'safe');
});
