/**
 * 多挂起恢复的完整性（2026-12-13 CR）：只恢复其中一部分时，未裁决调用会留下
 * 无配对 `tool_call`，下一轮投影必被厂商 400。恢复入口必须要求一次性裁决全部挂起项。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { AgentResumeGate } from '../../src/kernel/core/agent/agentResumeGate.ts';
import { PendingRequestFactory } from '../../src/kernel/core/pendingRequestFactory.ts';
import { eventFactory } from '../../src/kernel/core/eventFactory.ts';
import type { ResumeCommand } from '../../src/contracts/ports/runtime/agent/resumeCommand.ts';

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
