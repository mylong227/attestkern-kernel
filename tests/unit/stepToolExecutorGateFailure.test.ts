/**
 * 门禁端口异常的事件配对（2026-11-07 审计 P0 回归）。
 *
 * 「每步配对」铁律：一旦执行器决定尝试一次工具调用，事件流就必须同时留下
 * `toolCall` 与配对的 `toolResult`。旧实现里 `gate.gate` 的异常穿到调度器的
 * `safeExecute`，被转成失败结果后丢弃 ⇒ 事件流零痕迹（模型以为自己没调用过）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { LegacyStepBindings } from '../../src/kernel/composition/legacyStepBindings.ts';
import { SessionRecorder } from '../../src/kernel/composition/sessionRecorder.ts';
import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { AutoApproval } from '../../src/kernel/adapters/approval/autoApproval.ts';
import { PassthroughSandbox } from '../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import type { StepRunnerDeps } from '../../src/kernel/core/stepTypes/stepRunnerDeps.ts';

test('门禁抛异常：仍补录 tool_call + tool_result（不得零痕迹消失）', async () => {
  const recorder = new SessionRecorder(
    new AppendOnlyEventLog(),
    new SilentEventPort(),
    'sess-gate-boom',
  );
  const deps = {
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    recorder,
    gate: {
      gate: async (): Promise<never> => {
        throw new Error('gate exploded');
      },
    },
  } as unknown as StepRunnerDeps;
  const executor = LegacyStepBindings.tools(deps);
  await executor.run(
    [{ id: 'call-1', name: 'read_file', arguments: { path: 'a.ts' } }],
    { sessionId: 'sess-gate-boom', workspaceRoot: process.cwd() },
  );

  const events = recorder.allEvents();
  const call = events.find((event) => event.type === 'tool_call');
  const result = events.find((event) => event.type === 'tool_result');
  assert.ok(call !== undefined, '必须有 tool_call 事件');
  assert.ok(result !== undefined, '必须有配对的 tool_result 事件');
  const payload = result?.payload as { callId: string; ok: boolean; error?: string };
  assert.equal(payload.callId, 'call-1');
  assert.equal(payload.ok, false);
  assert.match(String(payload.error ?? ''), /gate exploded/u);
});
