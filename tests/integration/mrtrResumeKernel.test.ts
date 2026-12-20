import { testHost } from '../fixtures/testHost.ts';
import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AttestKernel } from '../../src/index.ts';
import { McpMrtrResumeBridge } from '../../src/mcp.ts';
import { AgentResumeGate } from '../../src/kernel/core/agent/agentResumeGate.ts';
import { McpGateway } from '../../src/protocols/mcp/mcpGateway.ts';
import { McpStatelessClient } from '../../src/protocols/mcp/mcpStatelessClient.ts';
import { RegistryToolPort } from '../../src/kernel/adapters/tool/registryToolPort.ts';
import { JsonlStorage } from '../../src/kernel/adapters/storage/jsonlStorage.ts';
import { PassthroughSandbox } from '../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { ENV, KernelEnv } from '../../src/kernel/config/kernelEnv.ts';
import { Shape } from '../../src/kernel/util/shapeGuard/shape.ts';
import { ToolCallPairs } from '../../src/kernel/core/toolCallPairs.ts';
import type { RpcMessage } from '../../src/contracts/ports/server/rpcMessage.ts';
import type { Transport } from '../../src/contracts/ports/server/transport.ts';

it('MRTR 自动批准逐项应答，一次性恢复令牌不能重复消费，重复编号与错误现场被拒绝', async () => {
  const call = { id: 'c:resume', name: 'mcp', arguments: {} };
  const approve = (continuation: Record<string, unknown>) => AgentResumeGate.run('s', [
    { requestId: 'c', action: 'approve', resumeToken: 't', continuation },
  ], async () => {
    const resume = () => AgentResumeGate.withTool(call, 's', async () => McpMrtrResumeBridge.resume(testHost.resume));
    const first = await resume();
    expect(await resume()).toBeUndefined();
    return first;
  });
  const input = { id: 'a' };
  expect(await approve({ protocol: 'mcp', requests: [input] })).toEqual({
    inputResponses: { a: { accept: true, content: true } },
  });
  await expect(approve({ protocol: 'other', requests: [] })).rejects.toThrow(/现场损坏/);
  await expect(approve({ protocol: 'mcp', requests: [input, input] })).rejects.toThrow(/逐项提供/);
});

/** 只实现本地测试服务器的 list/call，重试必须携带原始密封状态与回答。 */
class ReviewMcpTransport implements Transport {
  public readonly calls: Record<string, unknown>[] = [];
  private listener: ((message: RpcMessage) => void) | undefined;
  public onMessage(listener: (message: RpcMessage) => void): void { this.listener = listener; }
  public send(message: RpcMessage): void {
    if (!('method' in message) || !('id' in message)) return;
    let result: unknown;
    if (message.method === 'tools/list') {
      result = { tools: [{ name: 'consent', description: 'Read a reviewed local value', inputSchema: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'] } }] };
    } else if (message.method === 'tools/call') {
      const params = Shape.isObject(message.params) ? message.params : {};
      this.calls.push(params);
      if (params['requestState'] === undefined) {
        result = { resultType: 'input_required', requestState: 'sealed-review-state', inputRequests: { consent: { method: 'elicitation/create', params: { message: 'Confirm this value' } } } };
      } else {
        expect(params['requestState']).toBe('sealed-review-state');
        expect(params['arguments']).toEqual({ value: 'original' });
        expect(params['inputResponses']).toHaveProperty('consent.accept', true);
        result = { content: [{ type: 'text', text: 'reviewed-value' }], isError: false };
      }
    } else {
      result = {};
    }
    const response: RpcMessage = { jsonrpc: '2.0', id: message.id, result };
    queueMicrotask(() => this.listener?.(response));
  }
}

const cache = process.platform === 'win32' ? 'D:/CodexData/.codex/project-temp-cache/attestkern-kernel' : tmpdir();
mkdirSync(cache, { recursive: true });
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe('真实 MRTR 挂起与磁盘恢复', () => {
  it.each(['approve', 'override', 'deny'] as const)('%s 的 kind 守卫和跨内核 JSONL 恢复', async (action) => {
    const root = mkdtempSync(join(cache, 'mrtr-followup-')); roots.push(root);
    let generations = 0;
    const create = async () => {
      const transport = new ReviewMcpTransport();
      const client = new McpStatelessClient({
        transport,
        inputHandler: new McpMrtrResumeBridge(undefined, testHost.resume, testHost.pending),
        resume: testHost.resume,
      });
      const registry = new RegistryToolPort();
      const gateway = new McpGateway({ host: testHost, registry, context: { sessionId: 'bootstrap', workspaceRoot: root }, servers: [{ name: 'review', command: 'unused-local-fixture' }], allowedServers: ['review'], connector: {
        connect: async () => ({ client, info: { protocolVersion: '2026-07-28', capabilities: { tools: {} }, serverInfo: { name: 'local-review', version: '1' } }, close: () => client.close() }),
      } });
      await gateway.connectAll();
      const name = gateway.bridgedTools()[0]!;
      const model = { name: 'mrtr-model', generate: async () => ++generations === 1 ? { toolCalls: [{ id: 'mrtr-live-call', name, arguments: { value: 'original' } }] } : { text: 'done' } };
      const kernel = await KernelEnv.withSnapshot({ [ENV.home]: join(root, 'home') }, () => AttestKernel.create({ workspaceRoot: root, riskAcknowledgement: 'unsafe-adapter-combination', config: { extraTools: [{ definition: registry.list()[0]!, handler: (call, context) => registry.execute(call, context) }] }, storage: new JsonlStorage(join(root, 'sessions')), model, approvals: { name: 'allow', permitsEverything: true, decide: async () => 'allow' }, sandbox: new PassthroughSandbox(), workbench: false, maxSteps: 3 }));
      return { kernel, gateway, transport };
    };
    const first = await create();
    const suspended = await first.kernel.runTask('Read the reviewed value');
    try { expect(suspended.interrupted).toBe(true); expect(first.transport.calls).toHaveLength(1); }
    finally { await first.kernel.close(); first.gateway.close(); }
    const pending = suspended.pendingRequests![0]!;
    expect(pending.kind).toBe('question');
    expect(pending.continuation).toMatchObject({ protocol: 'mcp', requestState: 'sealed-review-state' });
    const second = await create();
    try {
      if (action === 'approve') {
        await expect(second.kernel.resumeSuspended(suspended.sessionId, [{ requestId: pending.requestId, resumeToken: pending.resumeToken, action: 'approve' }])).rejects.toMatchObject({ code: 'RESUME_INVALID' });
        expect(second.transport.calls).toHaveLength(0);
      }
      const result = await second.kernel.resumeSuspended(suspended.sessionId, action === 'deny' ? [{ requestId: pending.requestId, resumeToken: pending.resumeToken, action: 'deny' }] : [{ requestId: pending.requestId, resumeToken: pending.resumeToken, action: 'override', overrideArgs: { inputResponses: { consent: { accept: true, content: 'reviewed' } } } }]);
      expect(result.interrupted).not.toBe(true);
      expect(second.transport.calls).toHaveLength(action === 'deny' ? 0 : 1);
      expect(ToolCallPairs.of(result.events).pending()).toEqual([]);
      expect(result.events.some((event) => event.type === 'turn_resumed')).toBe(true);
      if (action === 'deny') expect(result.events.some((event) => event.type === 'tool_result' && Shape.isObject(event.payload) && event.payload['ok'] === false)).toBe(true);
      else expect(result.events.some((event) => event.type === 'tool_result' && JSON.stringify(event.payload).includes('reviewed-value'))).toBe(true);
    } finally { await second.kernel.close(); second.gateway.close(); }
  });
});
