import { describe, expect, it } from 'vitest';
import { McpTaskLoop } from '../../src/protocols/mcp/mcpTaskLoop.js';
import { McpMrtrResumeBridge } from '../../src/protocols/mcp/mcpMrtrResumeBridge.js';
import { OmniError } from '../../src/contracts/errors/omniError.js';
import type { McpTaskRecord } from '../../src/contracts/ports/mcp/mcpTaskPort.js';
import type { McpInputRequest, McpInputResponse } from '../../src/contracts/ports/mcp/mcpInputHandler.js';

/** R4'：Tasks 驱动循环 + MRTR↔R1 桥契约。 */
describe('McpTaskLoop', () => {
  const record = (status: McpTaskRecord['status'], pollIntervalMs?: number): McpTaskRecord => ({
    taskId: 't1',
    status,
    ...(pollIntervalMs !== undefined ? { pollIntervalMs } : {}),
  });

  it('working → completed 轮询到终态', async () => {
    const states: McpTaskRecord[] = [record('working', 1), record('working', 1), record('completed')];
    let cursor = 0;
    const task = await McpTaskLoop.waitForTerminal(
      { get: async () => states[cursor++] ?? states[cursor - 1]! },
      't1',
      { minPollMs: 1, maxWaitMs: 2_000 },
    );
    expect(task.status).toBe('completed');
  });

  it('input_required → update 回填 → completed', async () => {
    const states: McpTaskRecord[] = [
      record('working', 1),
      { ...record('input_required'), inputRequests: { q1: {} } },
      record('completed'),
    ];
    let cursor = 0;
    let updated = false;
    const task = await McpTaskLoop.waitForTerminal(
      {
        get: async () => states[cursor++] ?? states[cursor - 1]!,
        update: async (_id, responses) => {
          updated = true;
          expect(responses).toEqual({ answer: 42 });
          return states[states.length - 1]!;
        },
        onInputRequired: async () => ({ answer: 42 }),
      },
      't1',
      { minPollMs: 1, maxWaitMs: 2_000 },
    );
    expect(updated).toBe(true);
    expect(task.status).toBe('completed');
  });

  it('任务消失 fail-closed（NOT_FOUND）', async () => {
    await expect(
      McpTaskLoop.waitForTerminal({ get: async () => undefined }, 'gone', { minPollMs: 1 }),
    ).rejects.toThrow(OmniError);
  });

  it('超限抛 TIMEOUT；abort 即止', async () => {
    await expect(
      McpTaskLoop.waitForTerminal(
        { get: async () => record('working', 1) },
        't1',
        { minPollMs: 1, maxWaitMs: 30 },
      ),
    ).rejects.toThrow(OmniError);
    const controller = new AbortController();
    controller.abort();
    await expect(
      McpTaskLoop.waitForTerminal(
        { get: async () => record('working', 1_000) },
        't1',
        { minPollMs: 1, signal: controller.signal },
      ),
    ).rejects.toThrow(OmniError);
  });

  it('failed/cancelled 也是终态', () => {
    expect(McpTaskLoop.isTerminal('failed')).toBe(true);
    expect(McpTaskLoop.isTerminal('cancelled')).toBe(true);
    expect(McpTaskLoop.isTerminal('working')).toBe(false);
    expect(McpTaskLoop.isTerminal('input_required')).toBe(false);
  });
});

describe('McpMrtrResumeBridge', () => {
  const request = (id: string): McpInputRequest => ({ id, prompt: '允许调用?', raw: {} });

  it('无回答器 fail-closed（NOT_CONFIGURED）', async () => {
    const bridge = new McpMrtrResumeBridge(undefined);
    await expect(bridge.resolve([request('q1')])).rejects.toThrow(OmniError);
  });

  it('普通回答原样透传；pendingRequest 随 raw 下发（含 token）', async () => {
    let seenToken: string | undefined;
    const bridge = new McpMrtrResumeBridge({
      resolve: async (requests) => {
        const raw = (requests[0]?.raw as { pendingRequest?: { resumeToken?: string } })?.pendingRequest;
        seenToken = raw?.resumeToken;
        return requests.map((r) => ({ id: r.id, value: 'plain' }));
      },
    });
    const responses = await bridge.resolve([request('q1')]);
    expect(responses[0]).toEqual({ id: 'q1', value: 'plain' });
    expect(typeof seenToken).toBe('string');
  });

  it('ResumeCommand 形状回答：approve→true / deny→false / override→参数；token 不符拒', async () => {
    const tokens = new Map<string, string>();
    const bridge = new McpMrtrResumeBridge({
      resolve: async (requests) => {
        for (const r of requests) {
          tokens.set(
            r.id,
            ((r.raw as { pendingRequest?: { resumeToken?: string } })?.pendingRequest?.resumeToken) ?? '',
          );
        }
        return [
          { id: 'q1', value: { action: 'approve', resumeToken: tokens.get('q1') } },
          { id: 'q2', value: { action: 'deny', resumeToken: tokens.get('q2') } },
          { id: 'q3', value: { action: 'override', resumeToken: tokens.get('q3'), overrideArgs: { city: 'Paris' } } },
        ];
      },
    });
    const responses = await bridge.resolve([request('q1'), request('q2'), request('q3')]);
    expect(responses[0]?.value).toBe(true);
    expect(responses[1]?.value).toBe(false);
    expect(responses[2]?.value).toEqual({ city: 'Paris' });

    const forged = new McpMrtrResumeBridge({
      resolve: async (requests) => [{ id: requests[0]!.id, value: { action: 'approve', resumeToken: 'forged' } }],
    });
    await expect(forged.resolve([request('q1')])).rejects.toThrow(OmniError);
  });
});
