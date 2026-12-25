import assert from 'node:assert/strict';
import { test } from 'vitest';
import { DurableResumeGuard } from '../../src/kernel/core/durable/durableResumeGuard.ts';
import type { DurableResumeRequest } from '../../src/contracts/ports/runtime/durable/durableResumeRequest.ts';

const req = (over: Partial<DurableResumeRequest> = {}): DurableResumeRequest => ({
  unit: { unitId: 'u-1', completed: true, effectIds: ['e-1'], checkpointLabel: 'cp-1' },
  effects: [{ effectId: 'e-1', state: 'completed' }],
  version: { checkpointVersion: 'v1', currentVersion: 'v1', compatible: true },
  ...over,
});

test('已完成单元 + 无歧义 effect + 版本一致 → 可安全恢复', () => {
  const r = DurableResumeGuard.evaluate(req());
  assert.equal(r.canResume, true);
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.ambiguousEffects, []);
});

test('effect=unknown → EFFECT_AMBIGUOUS + 定位 effectId', () => {
  const r = DurableResumeGuard.evaluate(req({
    unit: { unitId: 'u-1', completed: true, effectIds: ['e-1', 'e-2', 'e-3'] },
    effects: [
      { effectId: 'e-1', state: 'retry_safe' },
      { effectId: 'e-2', state: 'unknown' },
      { effectId: 'e-3', state: 'unknown' },
    ],
  }));
  assert.equal(r.canResume, false);
  assert.ok(r.problems.includes('EFFECT_AMBIGUOUS'));
  assert.deepEqual(r.ambiguousEffects, ['e-2', 'e-3']);
});

test('版本不一致且未声明兼容 → VERSION_INCOMPATIBLE', () => {
  const r = DurableResumeGuard.evaluate(req({
    version: { checkpointVersion: 'v1', currentVersion: 'v2', compatible: false },
  }));
  assert.equal(r.canResume, false);
  assert.ok(r.problems.includes('VERSION_INCOMPATIBLE'));
});

test('版本不一致但显式声明兼容 → 不阻断', () => {
  const r = DurableResumeGuard.evaluate(req({
    version: { checkpointVersion: 'v1', currentVersion: 'v2', compatible: true },
  }));
  assert.equal(r.canResume, true);
});

test('单元未完成 → UNIT_INCOMPLETE', () => {
  const r = DurableResumeGuard.evaluate(req({
    unit: { unitId: 'u-1', completed: false, effectIds: [] },
    effects: [],
  }));
  assert.equal(r.canResume, false);
  assert.ok(r.problems.includes('UNIT_INCOMPLETE'));
});

test('重复 effectId / 空字段 → INVALID_INPUT（fail-closed）', () => {
  const dup = DurableResumeGuard.evaluate(req({
    effects: [
      { effectId: 'e-1', state: 'completed' },
      { effectId: 'e-1', state: 'completed' },
    ],
  }));
  assert.equal(dup.canResume, false);
  assert.ok(dup.problems.includes('INVALID_INPUT'));

  const empty = DurableResumeGuard.evaluate(req({
    unit: { unitId: '  ', completed: true, effectIds: [] },
  }));
  assert.equal(empty.canResume, false);
  assert.ok(empty.problems.includes('INVALID_INPUT'));
});

test('多问题并存：去重且全部列出', () => {
  const r = DurableResumeGuard.evaluate(req({
    unit: { unitId: 'u-1', completed: false, effectIds: ['e-x'] },
    effects: [{ effectId: 'e-x', state: 'unknown' }],
    version: { checkpointVersion: 'v1', currentVersion: 'v2', compatible: false },
  }));
  assert.equal(r.canResume, false);
  assert.deepEqual(r.problems, ['EFFECT_AMBIGUOUS', 'VERSION_INCOMPATIBLE', 'UNIT_INCOMPLETE']);
});

test('null 脏输入 → INVALID_INPUT 且不抛裸异常（fail-closed）', () => {
  const dirty = DurableResumeGuard.evaluate({
    unit: null as never,
    effects: undefined as never,
    version: null as never,
  });
  assert.equal(dirty.canResume, false);
  assert.ok(dirty.problems.includes('INVALID_INPUT'));
  const nullRequest = DurableResumeGuard.evaluate(null as never);
  assert.equal(nullRequest.canResume, false);
  assert.deepEqual(nullRequest.problems, ['INVALID_INPUT']);
  assert.deepEqual(nullRequest.ambiguousEffects, []);
});

test('空 effects + 完成单元 + 版本一致 → 可恢复（无副作用单元）', () => {
  const r = DurableResumeGuard.evaluate(req({
    unit: { unitId: 'u-2', completed: true, effectIds: [] },
    effects: [],
  }));
  assert.equal(r.canResume, true);
});

test('recovery unit 与 effect 集合必须双向覆盖：缺项/越界均拒绝', () => {
  const missing = DurableResumeGuard.evaluate(req({
    unit: { unitId: 'u-1', completed: true, effectIds: ['e-1', 'e-2'] },
    effects: [{ effectId: 'e-1', state: 'completed' }],
  }));
  assert.equal(missing.canResume, false);
  assert.ok(missing.problems.includes('RECOVERY_UNIT_EFFECT_MISSING'));
  const extra = DurableResumeGuard.evaluate(req({
    unit: { unitId: 'u-1', completed: true, effectIds: [] },
    effects: [{ effectId: 'foreign', state: 'completed' }],
  }));
  assert.equal(extra.canResume, false);
  assert.ok(extra.problems.includes('RECOVERY_UNIT_EFFECT_UNKNOWN'));
});

test('持久化副作用的状态缺失或不是已知枚举时拒绝恢复', () => {
  const request = req();
  assert.equal(DurableResumeGuard.evaluate({ ...request, unit: { ...request.unit, effectIds: ['e-1', 'e-1'] } }).canResume, false);
  for (const state of [undefined, 'pending', null, 0]) {
    const verdict = DurableResumeGuard.evaluate(req({ effects: [{ effectId: 'e-1', state: state as never }] }));
    assert.equal(verdict.canResume, false);
    assert.ok(verdict.problems.includes('INVALID_INPUT'));
  }
});
