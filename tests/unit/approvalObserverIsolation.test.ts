/**
 * 审批观测面必须**按会话**隔离（2026-11-11 审计 P1 回归）。
 *
 * 缺陷形态：`ToolGate` 是 runtime 级单实例、被所有会话共享，而审批观测器只有一个槽位；
 * 每个回合的 `StepToolExecutor` 构造时覆盖它。两个会话并发时，A 的审批事件写进 B 的
 * 审计链（含 A 的工具名/目标），A 自己的审计反而缺证据——跨会话数据泄漏 + 审计伪证。
 *
 * 判据：两个会话各跑一次需要审批的调用，各自的事件流只含自己那条 approval 记录。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ToolGate } from '../../src/kernel/composition/toolGate.ts';
import type { StepToolExecutor } from '../../src/kernel/core/stepToolExecutor.ts';
import { LegacyStepBindings } from '../../src/kernel/composition/legacyStepBindings.ts';
import { SessionRecorder } from '../../src/kernel/composition/sessionRecorder.ts';
import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { AutoApproval } from '../../src/kernel/adapters/approval/autoApproval.ts';
import { PassthroughSandbox } from '../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { AuditRecorderFactory } from '../../src/kernel/receipts/auditRecorder/auditRecorderFactory.ts';
import type { StepRunnerDeps } from '../../src/kernel/core/stepTypes/stepRunnerDeps.ts';
import type { AuditEventPayload } from '../../src/contracts/ports/receipts/auditRecord/auditEventPayload.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolPort } from '../../src/contracts/ports/tool/tool/toolPort.ts';
import type { ToolResult } from '../../src/contracts/ports/tool/tool/toolResult.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';

/** 只回成功结果的工具端口（审批在门禁层发生）。 */
class EchoTools implements ToolPort {
  public readonly name = 'echo';

  /** @returns 空工具定义。 */
  public list(): readonly never[] {
    return [];
  }

  /**
   * @param call 工具调用。
   * @returns 成功结果。
   */
  public async execute(call: ToolCall): Promise<ToolResult> {
    return { callId: call.id, ok: true, output: 'ok' };
  }
}

/** 取事件流里 approval 审计记录的 callId（`ap:<callId>`，按发生序）。 */
const approvalCallIds = (events: readonly SessionEvent[]): string[] =>
  events
    .filter((event) => event.type === 'audit')
    .map((event) => (event.payload as AuditEventPayload).record)
    .filter((record) => record.kind === 'approval')
    .map((record) => String((record as { approvalId?: unknown }).approvalId ?? '').replace(/^ap:/u, ''));

/** 构造共享同一门禁的单步执行器。 */
const executorOf = (gate: ToolGate, recorder: SessionRecorder): StepToolExecutor =>
  LegacyStepBindings.tools({
    gate,
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    recorder,
    tools: new EchoTools(),
    auditRecords: true,
    auditRecorderFactory: new AuditRecorderFactory(),
  } as unknown as StepRunnerDeps);

test('共享 ToolGate：并发会话的审批审计记录互不串账', async () => {
  const gate = new ToolGate({
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
  });
  const recorderA = new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), 'sess-a');
  const recorderB = new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), 'sess-b');
  const executorA = executorOf(gate, recorderA);
  const executorB = executorOf(gate, recorderB);

  await Promise.all([
    executorA.run([{ id: 'call-a', name: 'read_a', arguments: {} }], {
      sessionId: 'sess-a',
      workspaceRoot: process.cwd(),
    }),
    executorB.run([{ id: 'call-b', name: 'read_b', arguments: {} }], {
      sessionId: 'sess-b',
      workspaceRoot: process.cwd(),
    }),
  ]);

  const namesA = approvalCallIds(recorderA.allEvents());
  const namesB = approvalCallIds(recorderB.allEvents());
  assert.ok(namesA.length > 0, 'A 的审批记录必须落在 A 自己的审计链上（旧实现会落到 B）');
  assert.ok(namesB.length > 0, 'B 的审批记录必须落在 B 自己的审计链上');
  assert.deepEqual(new Set(namesA), new Set(['call-a']), `A 链混入了别人的审批：${JSON.stringify(namesA)}`);
  assert.deepEqual(new Set(namesB), new Set(['call-b']), `B 链混入了别人的审批：${JSON.stringify(namesB)}`);
});

test('审批观测器在批次结束后反注册（共享门禁不得钉住旧回合记录器）', async () => {
  const gate = new ToolGate({
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
  });
  const recorder = new SessionRecorder(new AppendOnlyEventLog(), new SilentEventPort(), 'sess-c');
  const executor = executorOf(gate, recorder);
  await executor.run([{ id: 'call-c', name: 'read_c', arguments: {} }], {
    sessionId: 'sess-c',
    workspaceRoot: process.cwd(),
  });
  const before = approvalCallIds(recorder.allEvents()).length;
  // 批次已结束：此时门禁上不应再有 sess-c 的观察者（再触发一次审批不会写进已结束回合）。
  await gate.gate({ id: 'call-late', name: 'read_late', arguments: {} }, 'sess-c');
  assert.equal(
    approvalCallIds(recorder.allEvents()).length,
    before,
    '批次结束后仍收到审批事件 ⇒ 观察者未反注册（长会话会累积旧记录器闭包）',
  );
});
