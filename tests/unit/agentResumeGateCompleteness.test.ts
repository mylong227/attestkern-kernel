/**
 * 多挂起恢复的完整性（2026-12-13 CR）：只恢复其中一部分时，未裁决调用会留下
 * 无配对 `tool_call`，下一轮投影必被厂商 400。恢复入口必须要求一次性裁决全部挂起项。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { AgentResumeGate } from '../../src/kernel/core/agent/agentResumeGate.ts';
import { AgentTurnSetup } from '../../src/kernel/core/agentTurnSetup.ts';
import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { SessionRecorder } from '../../src/kernel/composition/sessionRecorder.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { PendingRequestFactory } from '../../src/kernel/core/pendingRequestFactory.ts';
import { eventFactory } from '../../src/kernel/composition/eventFactory.ts';
import type { ResumeCommand } from '../../src/contracts/ports/runtime/agent/resumeCommand.ts';

test('普通续聊保留待审批调用，显式恢复拒绝重复裁决、原始调用丢失和摘要漂移', async () => {
  const sid = 'sess-resume';
  const args = { path: 'a.ts' };
  const pending = PendingRequestFactory.approval({ requestId: 'c1', toolName: 'read_file', target: args.path, args });
  const events = [
    eventFactory.toolCall(sid, pending.requestId, 'read_file', args),
    eventFactory.turnInterrupted(sid, [pending], 'approval-suspended'),
  ];
  const eventLog = new AppendOnlyEventLog();
  for (const event of events) eventLog.append(event);
  const recorder = new SessionRecorder(eventLog, new SilentEventPort(), sid);
  await AgentTurnSetup.beginTurn({ openSession: () => {}, requirePlanning: () => {} },
    { eventLog, recorder, mode: 'resume', sessionId: sid, prompt: '继续' });
  assert.deepEqual(eventLog.all().map((event) => event.type), ['tool_call', 'turn_interrupted', 'user']);

  const command: ResumeCommand = { requestId: pending.requestId, action: 'approve', resumeToken: pending.resumeToken };
  await assert.rejects(AgentResumeGate.admit(async () => events, sid, [command, command]), /重复恢复命令/u);
  await assert.rejects(AgentResumeGate.admit(async () => events.slice(1), sid, [command]), /漂移/u);
  const drift = eventFactory.toolCall(sid, pending.requestId, 'read_file', { path: 'other.ts' });
  await assert.rejects(AgentResumeGate.admit(async () => [drift, ...events.slice(1)], sid, [command]), /漂移/u);
  assert.throws(() => AgentResumeGate.schedule({ id: 'c', name: 'read_file', arguments: {} }), /会话上下文/u);
});

test('AgentResumeGate.admit：多挂起只给一部分命令 ⇒ RESUME_INVALID（不得留下孤儿 tool_call）', async () => {
  const first = PendingRequestFactory.approval({
    requestId: 'c1',
    toolName: 'read_file',
    target: 'a.ts',
    args: { path: 'a.ts' },
  });
  const second = PendingRequestFactory.approval({
    requestId: 'c2',
    toolName: 'read_file',
    target: 'b.ts',
    args: { path: 'b.ts' },
  });
  const events = [
    eventFactory.toolCall('sess-resume-all', 'c1', 'read_file', { path: 'a.ts' }),
    eventFactory.toolCall('sess-resume-all', 'c2', 'read_file', { path: 'b.ts' }),
    eventFactory.turnInterrupted('sess-resume-all', [first, second], 'approval-suspended'),
  ];
  const onlyFirst: ResumeCommand = {
    requestId: 'c1',
    resumeToken: first.resumeToken,
    action: 'deny',
  };

  await assert.rejects(
    () => AgentResumeGate.admit(async () => events, 'sess-resume-all', [onlyFirst]),
    /未裁决|全部恢复命令/u,
  );

  const both = await AgentResumeGate.admit(async () => events, 'sess-resume-all', [
    onlyFirst,
    { requestId: 'c2', resumeToken: second.resumeToken, action: 'deny' },
  ]);
  assert.equal(both.length, 2);
});

test('恢复动作与挂起类别匹配：kind 缺省按 approval，question 类别不接受 approve', () => {
  const base = PendingRequestFactory.approval({ requestId: 'c3', toolName: 'read_file', target: 'c.ts', args: { path: 'c.ts' } });
  // 挂起项缺 kind（历史事件/显式 Partial 构造）时按 approval 校验动作。
  PendingRequestFactory.assertResumeMatches(
    { requestId: base.requestId, resumeToken: base.resumeToken },
    { requestId: base.requestId, resumeToken: base.resumeToken, action: 'approve' },
  );
  // question 类别只接受 deny/override，approve 必须拒绝。
  assert.throws(
    () => PendingRequestFactory.assertResumeMatches(
      { requestId: base.requestId, resumeToken: base.resumeToken, kind: 'question' },
      { requestId: base.requestId, resumeToken: base.resumeToken, action: 'approve' },
    ),
    /不匹配/u,
  );
});
