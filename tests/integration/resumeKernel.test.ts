/** 使用内部装配夹具验证公开内核入口的真实集成链。 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AttestKernel, MemoryStorage, PassthroughSandbox } from '../../src/index.ts';
import type { ApprovalDecision, ApprovalPort, ToolCall, ToolPort } from '../../src/index.ts';
import { KernelEnv } from '../../src/kernel/config/kernelEnv.ts';
import { ENV } from '../../src/contracts/ports/config/envName.ts';
import { CachedApproval } from '../../src/kernel/adapters/approval/cachedApproval.ts';
import { AskUserTool } from '../../src/kernel/adapters/tool/plan/askUserTool.ts';
import { EventFactory } from '../../src/kernel/composition/eventFactory.ts';
import { PendingRequestFactory } from '../../src/kernel/core/pendingRequestFactory.ts';
import { ResumeCommandResolver } from '../../src/kernel/core/resumeCommandResolver.ts';
import { ToolCallPairs } from '../../src/kernel/core/toolCallPairs.ts';
import { ToolGate } from '../../src/kernel/composition/toolGate.ts';
import { TurnRunner } from '../../src/kernel/core/turnRunner.ts';

const cache = process.platform === 'win32' ? 'D:/CodexData/.codex/project-temp-cache/attestkern-kernel' : tmpdir();
mkdirSync(cache, { recursive: true });
const roots: string[] = [];
afterEach(() => { vi.useRealTimers(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe('真实内核恢复链', () => {
  it('deny 撤销原审批缓存键，迟到 allow 不进入缓存', async () => {
    let resolveLate: ((decision: ApprovalDecision) => void) | undefined;
    const approval = new CachedApproval({ name: 'late', decide: () => new Promise((resolve) => { resolveLate = resolve; }) });
    const args = { command: 'echo safe' }; const factory = new EventFactory(); const sid = 'late-session';
    const pending = PendingRequestFactory.approval({ requestId: 'late-call', toolName: 'shell', target: 'echo safe', args });
    const events = [factory.toolCall(sid, pending.requestId, 'shell', args), factory.turnInterrupted(sid, [pending], 'approval-suspended')];
    const waiting = approval.decide({ sessionId: sid, callId: pending.requestId, toolName: 'shell', target: 'echo safe', args });
    await ResumeCommandResolver.apply({ toolCall: () => {}, toolResult: () => {} }, approval, events, { requestId: pending.requestId, resumeToken: pending.resumeToken, action: 'deny' }, pending.payloadDigest);
    resolveLate?.('allow'); await waiting; expect(approval.size).toBe(0);
  });
  it('提问保持缺省无限等待；显式挂起模式超时产生 question 待处理项', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let answer: ((value: readonly { id: string; selected: readonly string[] }[]) => void) | undefined;
    const tool = new AskUserTool({ name: 'human', ask: () => new Promise((resolve) => { answer = resolve; }) }, undefined, new EventFactory());
    const call: ToolCall = { id: 'q-call', name: 'ask_user', arguments: { questions: [{ id: 'q', question: 'Choose?' }] } };
    let finished = false;
    const waiting = KernelEnv.withSnapshot({ [ENV.approvalSuspend]: '0' }, () => tool.handle(call, { sessionId: 'question', workspaceRoot: cache })).then((result) => { finished = true; return result; });
    await vi.advanceTimersByTimeAsync(300_001); expect(finished).toBe(false); answer?.([{ id: 'q', selected: ['yes'] }]); await waiting;
    const suspended = expect(KernelEnv.withSnapshot({ [ENV.approvalSuspend]: '1' }, () => tool.handle(call, { sessionId: 'question', workspaceRoot: cache }))).rejects.toMatchObject({ pendingRequest: { kind: 'question', requestId: 'q-call' } });
    await vi.advanceTimersByTimeAsync(300_001); await suspended;
  });
  it('真实 runTask 挂起落盘后，由第二个内核恢复并执行；挂起不算 workflow 成功', async () => {
    const root = mkdtempSync(join(cache, 'suspend-cr-')); roots.push(root);
    const storage = new MemoryStorage(); let modelCalls = 0; let executions = 0;
    const model = { name: 'one-tool', generate: async () => ++modelCalls === 1 ? { toolCalls: [{ id: 'live-call', name: 'cr_probe', arguments: { path: 'ok' } }] } : { text: 'done' } };
    const decide = vi.fn(() => new Promise<ApprovalDecision>(() => {}));
    const approvals: ApprovalPort = { name: 'suspending', permitsEverything: false, decide };
    const create = () => KernelEnv.withSnapshot({ [ENV.home]: join(root, 'home'), [ENV.approvalSuspend]: '1' }, () => AttestKernel.create({ workspaceRoot: root, storage, model, approvals, sandbox: new PassthroughSandbox(), workbench: false, maxSteps: 3, config: { extraTools: [{ definition: { name: 'cr_probe', description: 'probe', parameters: { type: 'object', properties: {} } }, handler: async (call) => { executions += 1; return { callId: call.id, ok: true, output: 'executed' }; } }] } }));
    const first = await create(); vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const turn = first.runTask('probe'); await vi.waitFor(() => expect(decide).toHaveBeenCalled(), { timeout: 5_000 });
    await vi.advanceTimersByTimeAsync(300_001); const suspended = await turn; vi.useRealTimers(); await first.close();
    expect(suspended.interrupted).toBe(true); expect(suspended.pendingRequests).toHaveLength(1); expect(executions).toBe(0);
    expect(TurnRunner.isWorkflowSuccess({ truncated: false, aborted: false, interrupted: true })).toBe(false);
    const second = await create();
    try {
      const pending = suspended.pendingRequests![0]!;
      const result = await second.resumeSuspended(suspended.sessionId, [{ requestId: pending.requestId, resumeToken: pending.resumeToken, action: 'approve' }]);
      expect(executions).toBe(1); expect(result.interrupted).not.toBe(true); expect(ToolCallPairs.of(await storage.load(result.sessionId)).pending()).toHaveLength(0);
    } finally { await second.close(); }
  });
  it('审批超时通过 Promise 拒绝，宿主进程不会收到 uncaughtException', async () => {
    const gate = new ToolGate({ approvals: { name: 'waiting', permitsEverything: false, decide: () => new Promise(() => {}) }, sandbox: new PassthroughSandbox(), approvalTimeoutMs: 5, onApprovalTimeout: 'suspend' });
    await expect(gate.gate({ id: 'c', name: 'read_file', arguments: { path: 'a' } }, 's')).rejects.toMatchObject({ code: 'TURN_SUSPENDED' });
  });

  it.each([{ action: 'approve', blocked: false }, { action: 'deny', blocked: false }, { action: 'override', blocked: false }, { action: 'override', blocked: true }] as const)('存储往返后 $action，sandbox blocked=$blocked，配对与缓存转发完整', async ({ action, blocked }) => {
    const root = mkdtempSync(join(cache, 'resume-cr-')); roots.push(root);
    const storage = new MemoryStorage();
    const completed = vi.fn();
    const approvals: ApprovalPort = new CachedApproval({ name: 'host', permitsEverything: true, decide: async () => 'allow', complete: completed });
    const calls: ToolCall[] = [];
    const tools: ToolPort = { name: 'recording', list: () => [{ name: 'cr_probe', description: 'probe', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } }], execute: async (call) => { calls.push(call); return { callId: call.id, ok: true, output: 'file-content' }; } };
    const env = { [ENV.home]: join(root, 'home'), [ENV.approvalSuspend]: '1', ATTESTKERN_REPO_MAP: '0' };
    const create = () => KernelEnv.withSnapshot(env, () => AttestKernel.create({ workspaceRoot: root, riskAcknowledgement: 'unsafe-adapter-combination', storage, approvals, config: { extraTools: [{ definition: tools.list()[0]!, handler: (call, ctx) => tools.execute(call, ctx) }] }, model: { name: 'done', generate: async () => ({ text: 'done' }) }, sandbox: blocked ? { name: 'blocked', check: async () => ({ allowed: false, reason: 'test-denial', category: 'os' }) } : new PassthroughSandbox(), workbench: false, maxSteps: 2 }));
    const original = await create();
    const pending = PendingRequestFactory.approval({ requestId: 'call-1', toolName: 'cr_probe', target: 'original', args: { path: 'original' } });
    const factory = new EventFactory();
    await storage.save('session', [factory.toolCall('session', 'call-1', 'cr_probe', { path: 'original' }), factory.turnInterrupted('session', [pending], 'approval-suspended')]);
    await original.close();
    const restarted = await create();
    try {
      await expect(restarted.resumeSuspended('session', [{ requestId: pending.requestId, resumeToken: 'forged', action: 'approve' }])).rejects.toMatchObject({ code: 'RESUME_INVALID' });
      const [result] = await Promise.all([restarted.resumeSuspended('session', [{ requestId: pending.requestId, resumeToken: pending.resumeToken, action, ...(action === 'override' ? { overrideArgs: { path: 'adjusted' } } : {}) }]), restarted.runTask('unrelated concurrent session')]);
      expect(completed).toHaveBeenCalledTimes(1);
      expect(calls).toHaveLength(action === 'deny' || blocked ? 0 : 1);
      if (action !== 'deny' && !blocked) expect(calls[0]?.arguments).toEqual({ path: action === 'override' ? 'adjusted' : 'original' });
      const events = await storage.load(result.sessionId);
      expect(events.some((event) => event.type === 'turn_resumed')).toBe(true);
      expect(ToolCallPairs.of(events).pending()).toHaveLength(0);
      await expect(restarted.resumeSuspended('session', [{ requestId: pending.requestId, resumeToken: pending.resumeToken, action: 'approve' }])).rejects.toMatchObject({ code: 'RESUME_INVALID' });
      if (action !== 'deny') expect(events.some((event) => event.type === 'tool_result' && (event.payload as { callId: string; ok: boolean }).callId.endsWith(action === 'override' ? ':override' : ':resume') && (event.payload as { ok: boolean }).ok === !blocked)).toBe(true);
    } finally { await restarted.close(); }
  });

  it('question 恢复把宿主答案交给 UserResponder，模型参数不能自行提供答案', async () => {
    const root = mkdtempSync(join(cache, 'question-cr-')); roots.push(root);
    const storage = new MemoryStorage(); const complete = vi.fn(async () => {}); const ask = vi.fn(async () => []);
    const kernel = await KernelEnv.withSnapshot({ [ENV.home]: join(root, 'home') }, () => AttestKernel.create({ workspaceRoot: root, riskAcknowledgement: 'unsafe-adapter-combination', storage, approvals: { name: 'allow', permitsEverything: true, decide: async () => 'allow' }, model: { name: 'done', generate: async () => ({ text: 'done' }) }, sandbox: new PassthroughSandbox(), workbench: false, maxSteps: 2, config: { userResponder: { name: 'human', ask, complete } } }));
    const args = { questions: [{ id: 'q', question: 'Choose?' }] }; const factory = new EventFactory();
    const pending = PendingRequestFactory.approval({ requestId: 'question-call', toolName: 'ask_user', target: 'q', args, kind: 'question' });
    await storage.save('question', [factory.toolCall('question', pending.requestId, 'ask_user', args), factory.turnInterrupted('question', [pending], 'question-suspended')]);
    try {
      await kernel.resumeSuspended('question', [{ requestId: pending.requestId, resumeToken: pending.resumeToken, action: 'override', overrideArgs: { answers: [{ id: 'q', selected: ['yes'] }] } }]);
      expect(ask).not.toHaveBeenCalled(); expect(complete).toHaveBeenCalledWith([{ id: 'q', selected: ['yes'] }], { sessionId: 'question' }, pending.resumeToken);
    } finally { await kernel.close(); }
  });
});
