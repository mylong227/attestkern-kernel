/**
 * LoopGuard 两处误杀回归（2026-11-08 审计 P1）。
 *
 * 背景 A（振荡误杀）：`edit-oscillation` 的判据取自**整个 `editLog` 窗口**，且触发后不清窗口
 * （与 resultLog :297-301 的纪律不一致）。于是 A→B→A 触发一次 nudge 后，下一步哪怕只是
 * `read_file`，也会**再次**返回 edit-oscillation ⇒ 连续两次 ⇒ abort 杀掉整个回合。
 * 背景 B（软时限吞掉检测器）：软时限检查在**任何检测器之前** return，到点后每一步都是被
 * 去重抑制的 no-op——exact-repeat / cycle / redundant-result / edit 维度全部失效。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { LoopGuard } from '../../src/kernel/core/loop/loopGuard.ts';
import { TOOL_NAMES } from '../../src/contracts/ports/tool/toolNames.ts';
import type { LoopDecision, LoopObservation } from '../../src/kernel/core/loop/loopGuard.ts';

/** 构造一条只含单个工具调用的观测。 */
const oneCall = (
  name: string,
  args: Record<string, unknown>,
  ts?: number,
): LoopObservation => ({
  toolCalls: [{ name, arguments: args }],
  ...(ts === undefined ? {} : { ts }),
});

test('edit-oscillation：A→B→A 先 nudge，随后的只读步必须放行（旧实现直接 abort）', () => {
  const guard = new LoopGuard({
    maxExactRepeats: 0,
    cycleWindow: 0,
    maxRedundantResults: 0,
  });
  const write = (content: string): LoopObservation =>
    oneCall(TOOL_NAMES.writeFile, { path: 'src/f.ts', content });

  assert.equal(guard.observe(write('A')).kind, 'allow', '第 1 次写放行');
  assert.equal(guard.observe(write('B')).kind, 'allow', '第 2 次写放行');
  const third = guard.observe(write('A'));
  assert.equal(third.kind, 'nudge', 'A→B→A 首次触发只劝停');
  assert.equal(third.kind === 'nudge' ? third.violation : '', 'edit-oscillation');

  const readBack = guard.observe(oneCall(TOOL_NAMES.readFile, { path: 'src/f.ts' }));
  assert.equal(
    readBack.kind,
    'allow',
    '只读步不得因历史振荡被熔断（旧实现：该步 abort，整个回合被杀）',
  );
  const readOther = guard.observe(oneCall(TOOL_NAMES.readFile, { path: 'src/g.ts' }));
  assert.equal(readOther.kind, 'allow', '后续只读步持续放行');
});

test('edit-thrash：触发即清窗口，模型改好后不得被同一段旧历史反复判违规', () => {
  const guard = new LoopGuard({
    maxExactRepeats: 0,
    cycleWindow: 0,
    maxRedundantResults: 0,
  });
  const write = (content: string): LoopObservation =>
    oneCall(TOOL_NAMES.writeFile, { path: 'src/hot.ts', content });
  const decisions: LoopDecision[] = [];
  for (let i = 0; i < 7; i += 1) {
    decisions.push(guard.observe(write(`rev-${String(i)}`)));
  }
  const seventh = decisions.at(-1);
  assert.equal(seventh?.kind, 'nudge', '同文件第 7 次写触发抖动劝停');
  assert.equal(
    seventh?.kind === 'nudge' ? seventh.violation : '',
    'edit-thrash',
  );

  const readBack = guard.observe(oneCall(TOOL_NAMES.readFile, { path: 'src/hot.ts' }));
  assert.equal(readBack.kind, 'allow', '抖动劝停后的只读步必须放行（不得连续判违规→abort）');
});

test('soft-deadline：到点后检测器优先——重复调用升级 exact-repeat，而非被软提醒吞掉', () => {
  const guard = new LoopGuard({
    maxDurationMs: 0,
    softDeadlineMs: 500,
    maxExactRepeats: 3,
    cycleWindow: 0,
    maxRedundantResults: 0,
    editChecks: false,
  });
  const same = (ts: number): LoopObservation => oneCall('read_file', { path: 'a.ts' }, ts);

  assert.deepEqual(guard.observe(same(0)), { kind: 'allow' }, '起点步放行');
  const soft = guard.observe(same(1000));
  assert.equal(soft.kind, 'nudge', '越过软时限且本步健康 → 只劝收尾');
  assert.equal(soft.kind === 'nudge' ? soft.violation : '', 'soft-deadline');

  const repeated = guard.observe(same(1001));
  assert.equal(repeated.kind, 'nudge', '第 3 次同签名达 exact-repeat 上限（先劝）');
  assert.equal(
    repeated.kind === 'nudge' ? repeated.violation : '',
    'exact-repeat',
    '软时限不得吞掉失控检测（旧实现：后续每一步都返回 soft-deadline，检测器全失效）',
  );

  const escalated = guard.observe(same(1002));
  assert.equal(escalated.kind, 'abort', '连续第二轮违规必须升级 abort');
  assert.equal(escalated.kind === 'abort' ? escalated.violation : '', 'exact-repeat');
});
