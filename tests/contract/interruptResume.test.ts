import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  AttestKernel,
  ErrorCode,
  JsonlStorage,
  PassthroughSandbox,
  type AgentResult,
  type ApprovalPort,
  type ModelPort,
  type ToolCall,
} from '../../src/index.ts';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'interrupt-resume-'));
  vi.stubEnv('ATTESTKERN_HOME', join(root, 'home'));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

it.each(['approve', 'deny', 'override'] as const)('重启后只允许一次有效的 %s 裁决', async (action) => {
  const calls: ToolCall[] = [];
  const decide = vi.fn<ApprovalPort['decide']>().mockResolvedValue('allow')
    .mockImplementationOnce(() => new Promise(() => {}));
  const complete = vi.fn<NonNullable<ApprovalPort['complete']>>().mockResolvedValue(undefined);
  const open = (model: ModelPort) => AttestKernel.create({
    workspaceRoot: root,
    storage: new JsonlStorage(join(root, 'sessions')),
    model,
    approvals: { name: 'host', permitsEverything: false, decide, complete },
    sandbox: new PassthroughSandbox(),
    workbench: false,
    maxSteps: 3,
    config: {
      approvalSuspend: true,
      extraTools: [{
        definition: {
          name: 'resume_probe',
          description: '记录宿主批准的参数',
          parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
        },
        handler: async (call) => {
          calls.push(call);
          return { callId: call.id, ok: true, output: 'executed' };
        },
      }],
    },
  });

  const first = await open({
    name: 'request',
    generate: async () => ({ toolCalls: [{ id: 'probe', name: 'resume_probe', arguments: { path: 'original' } }] }),
  });
  let suspended: AgentResult;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const turn = first.runTask('request approval');
    await vi.waitFor(() => expect(decide).toHaveBeenCalled(), { timeout: 5_000 });
    await vi.runOnlyPendingTimersAsync();
    suspended = await turn;
  } finally {
    vi.useRealTimers();
    await first.close();
  }
  expect(suspended.interrupted).toBe(true);
  expect(suspended.pendingRequests).toHaveLength(1);
  expect(calls).toHaveLength(0);
  const { sessionId } = suspended;
  const { requestId, resumeToken } = suspended.pendingRequests![0]!;
  const command = action === 'override'
    ? { requestId, resumeToken, action, overrideArgs: { path: 'adjusted' } }
    : { requestId, resumeToken, action };
  const second = await open({ name: 'finish', generate: async () => ({ text: 'done' }) });
  try {
    await expect(second.resumeSuspended(sessionId, [{ ...command, resumeToken: 'forged' }]))
      .rejects.toMatchObject({ code: ErrorCode.RESUME_INVALID });
    expect(complete).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);

    const result = await second.resumeSuspended(sessionId, [command]);
    expect(result.interrupted).not.toBe(true);
    expect(result.sessionId).toBe(sessionId);
    expect(result.events.filter((event) => event.type === 'turn_resumed'))
      .toMatchObject([{ payload: { requestId, action } }]);
    expect(result.events).toContainEqual(expect.objectContaining({
      type: 'tool_result', payload: expect.objectContaining({ callId: requestId, ok: false }),
    }));
    await expect(second.resumeSuspended(sessionId, [command])).rejects.toMatchObject({ code: ErrorCode.RESUME_INVALID });
    expect(complete).toHaveBeenCalledTimes(1);
    expect(complete).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId, callId: requestId }),
      action === 'approve' ? 'allow' : 'deny',
      resumeToken,
    );
    expect(calls.map((call) => call.arguments)).toEqual(
      action === 'deny' ? [] : [{ path: action === 'override' ? 'adjusted' : 'original' }],
    );
  } finally {
    await second.close();
  }
});
