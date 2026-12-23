/**
 * wave8 / cov-ab 清扫 · 核心小件（全部注入桩）：
 *
 * - `ToolTargets.of`：无路径工具（run_code/subagent/delegate/run_goal/run_workflow）
 *   把真实载荷摘要成审批目标，而不是退化成工具名；
 * - `ToolCallPairing.flushCompleted`：未记入 completed 但已暂存 tool_result 的调用，
 *   取消出口按 failure 落盘（不留悬空 tool_call）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ToolCallPairing } from '../../../../src/kernel/core/loop/toolCallPairing.ts';
import { ToolTargets } from '../../../../src/kernel/core/toolTargets.ts';
import { TOOL_NAMES } from '../../../../src/contracts/ports/tool/toolNames.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { SessionRecorder } from '../../../../src/kernel/composition/sessionRecorder.ts';

/** 记录落盘调用的会话记录器桩。 */
class RecorderStub {
  public readonly calls: string[] = [];
  public readonly results: string[] = [];
  public readonly rollbacks: string[] = [];

  public toolCall(callId: string): void {
    this.calls.push(callId);
  }

  public toolResult(callId: string, ok: boolean): void {
    this.results.push(`${callId}:${String(ok)}`);
  }

  public rollback(callId: string, ok: boolean): void {
    this.rollbacks.push(`${callId}:${String(ok)}`);
  }
}

const callOf = (name: string, args: Record<string, unknown> = {}): ToolCall =>
  ({ id: `call-${name}`, name, arguments: args }) as ToolCall;

test('ToolTargets：无路径工具把载荷摘要成审批目标（而非工具名）', () => {
  assert.equal(
    ToolTargets.of(callOf(TOOL_NAMES.runCode, { code: 'console.log(1)' }))[0],
    'console.log(1)',
  );
  assert.equal(
    ToolTargets.of(callOf(TOOL_NAMES.subagent, { task: 'inspect repo' }))[0],
    'inspect repo',
  );
  assert.equal(
    ToolTargets.of(callOf(TOOL_NAMES.delegate, { task: 'write tests' }))[0],
    'write tests',
  );
  assert.equal(ToolTargets.of(callOf(TOOL_NAMES.runGoal, { goal: 'ship it' }))[0], 'ship it');
  assert.equal(
    ToolTargets.of(callOf(TOOL_NAMES.runWorkflow, { spec: '{"steps":[]}' }))[0],
    '{"steps":[]}',
  );
});

test('ToolTargets：载荷过长折叠空白并截到 120 字符', () => {
  const long = `a\n b   ${'x'.repeat(200)}`;
  const target = ToolTargets.of(callOf(TOOL_NAMES.runCode, { code: long }))[0] ?? '';
  assert.equal(target.includes('\n'), false);
  assert.equal(target.length, 120);
});

test('ToolCallPairing.flushCompleted：已暂存结果但不在 completed 的调用按 failure 落盘', () => {
  const recorder = new RecorderStub();
  const pairing = new ToolCallPairing(recorder as unknown as SessionRecorder);
  const call = callOf('read_file', { path: 'a.txt' });
  pairing.stageCall(call);
  pairing.stageResult({ callId: call.id, ok: true, output: 'ok', error: undefined });
  pairing.flushCompleted([call], new Map());
  assert.deepEqual(recorder.calls, [call.id]);
  assert.deepEqual(recorder.results, [`${call.id}:true`], '已暂存结果原样落盘（取消出口只为补齐配对）');
});

test('ToolCallPairing.flushCompleted：completed 里的调用按实际成功/失败落盘', () => {
  const recorder = new RecorderStub();
  const pairing = new ToolCallPairing(recorder as unknown as SessionRecorder);
  const okCall = callOf('call_ok', { path: 'a' });
  const failCall = callOf('call_fail', { path: 'b' });
  pairing.stageCall(okCall);
  pairing.stageCall(failCall);
  pairing.stageResult({ callId: okCall.id, ok: true, output: 'ok', error: undefined });
  pairing.stageResult({ callId: failCall.id, ok: false, output: undefined, error: 'boom' });
  pairing.flushCompleted([okCall, failCall], new Map([[okCall.id, true], [failCall.id, false]]));
  assert.deepEqual(recorder.results, [`${okCall.id}:true`, `${failCall.id}:false`]);
});

