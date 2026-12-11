/**
 * 确定性轨迹评测器判据（M101）：事件流 fold（畸形行跳过、结果配对回填）、规则四件套
 * （步数/白名单/调用指纹循环/错误率）、干净轨迹 0 findings、空轨迹如实呈现。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { TraceFold } from '../../src/kernel/eval/trajectoryScorer/traceFold.ts';
import { TrajectoryRules } from '../../src/kernel/eval/trajectoryScorer/trajectoryRules.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';

const event = (seq: number, type: SessionEvent['type'], payload: unknown): SessionEvent => ({
  id: `evt-${String(seq)}`,
  type,
  sessionId: 'trace-1',
  timestamp: new Date(1_700_000_000_000 + seq * 1_000).toISOString(),
  seq,
  payload,
});

const call = (seq: number, callId: string, name: string, args: unknown): SessionEvent =>
  event(seq, 'tool_call', { callId, name, args });

const result = (seq: number, callId: string, ok: boolean): SessionEvent =>
  event(seq, 'tool_result', { callId, ok, output: ok ? 'ok' : 'boom' });

test('m101-trace-eval: fold——有序调用投影 + 结果按 callId 配对回填；畸形 payload 跳过不抛', () => {
  const trajectory = TraceFold.fold([
    call(1, 'c1', 'web_fetch', { url: 'https://a.test' }),
    event(2, 'tool_call', { name: '缺 callId 的事件' }), // 畸形：跳过
    result(3, 'c1', true),
    call(4, 'c2', 'shell.run', { command: 'echo hi' }),
    result(5, 'c2', false),
    event(6, 'user', { content: '无关事件' }), // 非 tool 事件：忽略
  ]);
  assert.equal(trajectory.sessionId, 'trace-1');
  assert.equal(trajectory.calls.length, 2);
  assert.deepEqual(
    trajectory.calls.map((c) => c.name),
    ['web_fetch', 'shell.run'],
  );
  assert.equal(trajectory.calls[0]?.ok, true);
  assert.equal(trajectory.calls[1]?.ok, false);
  // P2-8：真实指纹断言——同参数同指纹、异参数异指纹；payload 兄弟字段
  // （thoughtSignature 等）不污染摘要；重复 callId 的结果 last-wins。
  const sameTwice = TraceFold.fold([
    call(1, 'x1', 'shell.run', { command: 'echo hi' }),
    call(2, 'x2', 'shell.run', { command: 'echo hi' }),
    call(3, 'x3', 'shell.run', { command: 'echo different' }),
    { ...event(4, 'tool_call', { callId: 'x4', name: 'shell.run', args: { command: 'echo hi' }, thoughtSignature: 'sig' }) },
    result(5, 'x1', true),
    result(6, 'x1', false),
  ]);
  const digests = sameTwice.calls.map((c) => c.argsDigest);
  assert.equal(digests[0], digests[1], '同参数 ⇒ 同指纹');
  assert.equal(digests[2] === digests[0], false, '异参数 ⇒ 异指纹');
  assert.equal(digests[3], digests[0], 'payload 兄弟字段（thoughtSignature）不污染摘要');
  const results = sameTwice.calls.filter((c) => c.callId === 'x1').map((c) => c.ok);
  assert.deepEqual(results, [false], '重复 callId 的结果 last-wins');
});

test('m101-trace-eval: 指纹循环命中——同 name+同参数重复超过阈值', () => {
  const trajectory = TraceFold.fold([
    call(1, 'c1', 'shell.run', { command: 'echo stuck' }),
    result(2, 'c1', false),
    call(3, 'c2', 'shell.run', { command: 'echo stuck' }),
    result(4, 'c2', false),
    call(5, 'c3', 'shell.run', { command: 'echo stuck' }),
    result(6, 'c3', false),
    call(7, 'c4', 'shell.run', { command: 'echo stuck' }),
    result(8, 'c4', false),
  ]);
  const verdict = TrajectoryRules.apply(trajectory, { loopRepeatThreshold: 3 });
  const loop = verdict.findings.find((finding) => finding.key === 'loop-fingerprint');
  assert.ok(loop !== undefined);
  assert.equal(loop.score, 0, '同指纹第 4 次调用（>3）命中循环');
  assert.equal(verdict.passed, false);
});

test('m101-trace-eval: 白名单命中——白名单外调用记 0；步数超界记 0；错误率超界记 0', () => {
  const trajectory = TraceFold.fold([
    call(1, 'c1', 'web_fetch', { url: 'https://a.test' }),
    result(2, 'c1', true),
    call(3, 'c2', 'shell.run', { command: 'rm -rf' }),
    result(4, 'c2', false),
  ]);
  const verdict = TrajectoryRules.apply(trajectory, {
    maxSteps: 1,
    toolWhitelist: ['web_fetch'],
    maxErrorRate: 0.5,
  });
  const byKey = new Map(verdict.findings.map((finding) => [finding.key, finding]));
  assert.equal(byKey.get('steps')?.score, 0, '2 次调用 > 上界 1');
  assert.equal(byKey.get('tool-whitelist')?.score, 0, 'shell.run 不在白名单');
  assert.equal(byKey.get('error-rate')?.score, 1, '错误率 0.5 = 上界 0.5：边界内（超过才违规）');
  // 上界收紧到 0.4 才命中。
  const stricter = TrajectoryRules.apply(trajectory, { maxErrorRate: 0.4 });
  assert.equal(stricter.findings.find((f) => f.key === 'error-rate')?.score, 0);
  assert.equal(verdict.passed, false);
});

test('m101-trace-eval: 干净轨迹 0 findings 之外全 1——passed=true', () => {
  const trajectory = TraceFold.fold([
    call(1, 'c1', 'web_fetch', { url: 'https://a.test' }),
    result(2, 'c1', true),
    call(3, 'c2', 'read_file', { path: 'README.md' }),
    result(4, 'c2', true),
  ]);
  const verdict = TrajectoryRules.apply(trajectory, {
    maxSteps: 10,
    toolWhitelist: ['web_fetch', 'read_file'],
    loopRepeatThreshold: 3,
    maxErrorRate: 0.5,
  });
  assert.equal(verdict.calls, 2);
  assert.deepEqual(
    verdict.findings.map((finding) => finding.score),
    [1, 1, 1, 1],
  );
  assert.equal(verdict.passed, true);
});

test('m101-trace-eval: 空事件流如实呈现——calls=0、未启用项不出 findings、不假装评过', () => {
  const trajectory = TraceFold.fold([]);
  assert.equal(trajectory.calls.length, 0);
  const verdict = TrajectoryRules.apply(trajectory, {});
  assert.equal(verdict.calls, 0);
  assert.deepEqual(verdict.findings, [], '未启用任何规则 = 无 findings（absent ≠ 0）');
  assert.equal(verdict.passed, true);
});
