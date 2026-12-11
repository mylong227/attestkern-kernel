/**
 * 参考轨迹匹配判据（M102）：四档 match mode（strict/unordered/subset/superset）×
 * 参数比对两态（exact=JCS 摘要 / ignore=只比工具名）矩阵；按工具 override；差异明细可读。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { TraceFold } from '../../src/kernel/eval/trajectoryScorer/traceFold.ts';
import { TraceMatch } from '../../src/kernel/eval/trajectoryScorer/traceMatch.ts';
import { TrajectoryRules } from '../../src/kernel/eval/trajectoryScorer/trajectoryRules.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';

const event = (seq: number, type: SessionEvent['type'], payload: unknown): SessionEvent => ({
  id: `evt-${String(seq)}`,
  type,
  sessionId: 'match-1',
  timestamp: new Date(1_700_000_000_000 + seq * 1_000).toISOString(),
  seq,
  payload,
});

const call = (seq: number, name: string, args: unknown): SessionEvent =>
  event(seq, 'tool_call', { callId: `c${String(seq)}`, name, args });

const result = (seq: number, ok = true): SessionEvent => event(seq, 'tool_result', { callId: `c${String(seq - 1)}`, ok });

/** 实际轨迹：web_fetch → shell.run → read_file。 */
const actual = TraceFold.fold([
  call(1, 'web_fetch', { url: 'https://a.test' }),
  result(2),
  call(3, 'shell.run', { command: 'echo hi' }),
  result(4),
  call(5, 'read_file', { path: 'README.md' }),
  result(6),
]);

/** 参考（子集语义锚点）：shell.run → read_file（无 web_fetch）。 */
const expectedSubset = { calls: [{ name: 'shell.run' }, { name: 'read_file' }] };

test('m102-trace-match: strict——同序同名通过；乱序/缺调/多调失败', () => {
  const same = TraceMatch.evaluate(actual, {
    calls: [{ name: 'web_fetch' }, { name: 'shell.run' }, { name: 'read_file' }],
  }, { mode: 'strict' });
  assert.equal(same.score, 1);
  const reordered = TraceMatch.evaluate(actual, {
    calls: [{ name: 'shell.run' }, { name: 'web_fetch' }, { name: 'read_file' }],
  }, { mode: 'strict' });
  assert.equal(reordered.score, 0, 'strict 对顺序敏感');
  const subsetOnly = TraceMatch.evaluate(actual, expectedSubset, { mode: 'strict' });
  assert.equal(subsetOnly.score, 0, 'strict 下实际多出 web_fetch 也算失败');
});

test('m102-trace-match: unordered——同集合乱序通过；集合不同失败', () => {
  const reordered = TraceMatch.evaluate(actual, {
    calls: [{ name: 'shell.run' }, { name: 'read_file' }, { name: 'web_fetch' }],
  }, { mode: 'unordered' });
  assert.equal(reordered.score, 1);
  const wrongSet = TraceMatch.evaluate(actual, {
    calls: [{ name: 'web_fetch' }, { name: 'shell.run' }, { name: 'view_image' }],
  }, { mode: 'unordered' });
  assert.equal(wrongSet.score, 0);
});

test('m102-trace-match: subset——实际 ⊆ 参考（多调即违规）；superset——实际 ⊇ 参考（多调放行）', () => {
  // subset：实际必须被参考覆盖——多出的 web_fetch 违规。
  const subsetFail = TraceMatch.evaluate(actual, expectedSubset, { mode: 'subset' });
  assert.equal(subsetFail.score, 0, '实际多出 web_fetch：actual ⊄ reference');
  const trimmed = TraceFold.fold([
    call(1, 'shell.run', { command: 'echo hi' }),
    result(2),
    call(3, 'read_file', { path: 'README.md' }),
    result(4),
  ]);
  const subsetOk = TraceMatch.evaluate(trimmed, expectedSubset, { mode: 'subset' });
  assert.equal(subsetOk.score, 1, '实际全部调用都在参考内');
  // superset：实际 ⊇ 参考——覆盖参考全部调用即可（多调放行）。
  const superset = TraceMatch.evaluate(actual, expectedSubset, { mode: 'superset' });
  assert.equal(superset.score, 1, '实际覆盖参考全部调用（还多）⇒ 通过');
  const supersetFail = TraceMatch.evaluate(actual, {
    calls: [{ name: 'web_fetch' }, { name: 'shell.run' }, { name: 'read_file' }, { name: 'view_image' }],
  }, { mode: 'superset' });
  assert.equal(supersetFail.score, 0, '参考要求 view_image 而实际没有 → 违规');
});

test('m102-trace-match: 参数比对——exact 下同参通过/异参失败/override 生效', () => {
  const expectedArgs = { calls: [{ name: 'shell.run', args: { command: 'echo hi' } }] };
  const sameArgs = TraceMatch.evaluate(actual, expectedArgs, { mode: 'superset', argsMatch: 'exact' });
  assert.equal(sameArgs.score, 1, '参数 JCS 摘要相等（键序不敏感）');
  const differentArgs = TraceMatch.evaluate(
    actual,
    { calls: [{ name: 'shell.run', args: { command: 'echo other' } }] },
    { mode: 'superset', argsMatch: 'exact' },
  );
  assert.equal(differentArgs.score, 0, 'exact 下参数不同 ⇒ 违规');
  const override = TraceMatch.evaluate(
    actual,
    { calls: [{ name: 'shell.run', args: { command: 'echo other' } }] },
    { mode: 'superset', argsMatch: 'ignore', argsMatchOverrides: { 'shell.run': 'exact' } },
  );
  assert.equal(override.score, 0, '按工具 override：shell.run 强制 exact');
});

test('m102-trace-match: 四档全过——同一干净轨迹在参考=实际时四档全 1 分', () => {
  const expected = { calls: [{ name: 'web_fetch' }, { name: 'shell.run' }, { name: 'read_file' }] };
  for (const mode of ['strict', 'unordered', 'subset', 'superset'] as const) {
    const verdict = TraceMatch.evaluate(actual, expected, { mode });
    assert.equal(verdict.score, 1, `${mode} 应通过`);
    assert.equal(verdict.key, 'trajectory-match');
  }
  // 与规则四件套组合：findings 合并判定。
  const verdict = TrajectoryRules.apply(actual, { maxSteps: 10 });
  const match = TraceMatch.evaluate(actual, expected, { mode: 'strict' });
  assert.equal(verdict.passed && match.score === 1, true);
});
