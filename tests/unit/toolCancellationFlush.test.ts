/**
 * 取消工具批不得丢弃「已完成调用」的审计事件（2026-11-08 审计 P1 回归）。
 *
 * 旧实现：`StepToolExecutor.run` 只在 `try` 内按 model-order flush，`finally` 一律
 * `stager.clear()`。一旦某个调用抛 `CancelledError`，ToolScheduler 在 allSettled 之后重抛，
 * `finally` 把**已完成调用**的 tool_call/tool_result 也清掉了——副作用的文件已写、命令已跑，
 * 审计流却是空的，事后无法复核「取消前到底做成了什么」。
 *
 * 修复口径：取消出口先按 model-order 落盘已完成调用的暂存动作（配对完整），再 clear()
 * 掉取消中未完成调用的残余（只暂存了 tool_call 的绝不写，否则留下悬空 tool 消息）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { StepToolExecutor } from '../../src/kernel/core/stepToolExecutor.ts';
import { SessionRecorder } from '../../src/kernel/core/sessionRecorder.ts';
import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { AutoApproval } from '../../src/kernel/adapters/approval/autoApproval.ts';
import { PassthroughSandbox } from '../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { CancelledError } from '../../src/kernel/core/loop/cancelledError.ts';
import type { StepRunnerDeps } from '../../src/kernel/core/stepTypes/stepRunnerDeps.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolPort } from '../../src/contracts/ports/tool/tool/toolPort.ts';
import type { ToolResult } from '../../src/contracts/ports/tool/tool/toolResult.ts';

/** 第一个调用成功（模拟 write_file 已落盘），第二个调用在执行中抛取消。 */
class TwoCallToolPort implements ToolPort {
  public readonly name = 'two-call';
  public readonly calls: string[] = [];

  /**
   * @returns 空的工具定义列表（本用例只走 execute）。
   */
  public list(): readonly never[] {
    return [];
  }

  /**
   * @param call 工具调用。
   * @returns 调用 1 的成功结果。
   * @throws CancelledError 调用 2（模拟用户在第二个工具执行中取消）。
   */
  public async execute(call: ToolCall): Promise<ToolResult> {
    this.calls.push(call.id);
    if (call.id === 'call-2') {
      throw new CancelledError('user');
    }
    return { callId: call.id, ok: true, output: 'file written' };
  }
}

/** 从事件流提取指定类型事件的 callId 序列。 */
class EventPayloads {
  /**
   * @param events 事件序列。
   * @param type 事件类型。
   * @returns 该类型事件的 callId 数组（保持事件顺序）。
   */
  public static callIdsOf(
    events: readonly { readonly type: string; readonly payload?: unknown }[],
    type: 'tool_call' | 'tool_result',
  ): string[] {
    return events
      .filter((event) => event.type === type)
      .map((event) => String((event.payload as { callId?: string } | undefined)?.callId));
  }
}

test('工具批取消：已完成调用保留配对事件，未完成调用不留孤儿 tool_call', async () => {
  const recorder = new SessionRecorder(
    new AppendOnlyEventLog(),
    new SilentEventPort(),
    'sess-cancel-flush',
  );
  const tools = new TwoCallToolPort();
  const deps = {
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    recorder,
    tools,
  } as unknown as StepRunnerDeps;

  const executor = new StepToolExecutor(deps);
  await assert.rejects(
    executor.run(
      [
        { id: 'call-1', name: 'read_a', arguments: {} },
        { id: 'call-2', name: 'read_b', arguments: {} },
      ],
      { sessionId: 'sess-cancel-flush', workspaceRoot: process.cwd() },
    ),
    (error: unknown) => error instanceof CancelledError,
    '取消必须原样穿透（不得被记成工具失败）',
  );

  assert.deepEqual(tools.calls, ['call-1', 'call-2'], '两个调用都应已尝试');
  const events = recorder.allEvents();
  assert.deepEqual(
    EventPayloads.callIdsOf(events, 'tool_call'),
    ['call-1'],
    '已完成调用的 tool_call 必须落盘；取消中的调用不得留孤儿 tool_call',
  );
  assert.deepEqual(
    EventPayloads.callIdsOf(events, 'tool_result'),
    ['call-1'],
    '已完成调用的 tool_result 必须配对落盘（副作用已发生，审计不能为空）',
  );
  const result = events.find((event) => event.type === 'tool_result');
  assert.equal(
    (result?.payload as { ok?: boolean } | undefined)?.ok,
    true,
    '已完成的成功结果不得被取消改写成失败',
  );
});
