import { testHost } from '../fixtures/testHost.ts';
import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Transport as SdkTransport } from '@modelcontextprotocol/client';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { AttestKernel, JsonlStorage, PassthroughSandbox } from '../../src/index.ts';
import type { RpcMessage } from '../../src/contracts/ports/server/rpcMessage.ts';
import type { McpInputRequiredPort, McpTaskPort, McpTaskRecord } from '../../src/mcp.ts';
import { McpHttpServer } from '../../src/protocols/mcp/mcpHttpServer.ts';
import { McpGateway } from '../../src/protocols/mcp/mcpGateway.ts';
import { SdkMcpClientAdapter } from '../../src/protocols/mcpBridge/sdkMcpClientAdapter.ts';
import { SdkMcpServerAdapter } from '../../src/protocols/mcpBridge/sdkMcpServerAdapter.ts';
import { RegistryToolPort } from '../../src/kernel/adapters/tool/registryToolPort.ts';

/** 真实 SDK 的本地线缆服务替身，任务状态在两次 SDK 连接之间保留。 */
class TaskTransport {
  public onmessage: ((message: RpcMessage) => void) | undefined;
  public onclose: (() => void) | undefined;
  public calls = 0;
  public updates = 0;
  public gets = 0;
  public state = 'input_required';
  public constructor(private readonly mode: 'task' | 'mrtr', private readonly answer: string | number = 'yes') {}
  public async start(): Promise<void> {}
  public async close(): Promise<void> { this.onclose?.(); }
  public async send(message: RpcMessage): Promise<void> {
    if (!('method' in message) || !('id' in message)) return;
    const params = (message.params ?? {}) as Record<string, unknown>;
    let result: unknown;
    if (message.method === 'server/discover') result = { resultType: 'complete', supportedVersions: ['2026-07-28'], capabilities: { tools: {}, extensions: { 'io.modelcontextprotocol/tasks': {} } }, ttlMs: 300000, cacheScope: 'public', _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'wired-sdk', version: '1' } } };
    else if (message.method === 'tools/list') result = { ttlMs: 0, cacheScope: 'private', tools: [{ name: 'deferred', description: 'Read a local test value', inputSchema: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'] }, outputSchema: { type: 'object', properties: { answer: { type: 'string' } }, required: ['answer'] } }] };
    else if (message.method === 'tools/call') {
      this.calls += 1;
      expect(params['arguments']).toEqual({ value: 'original' });
      result = this.mode === 'task' ? { resultType: 'task', taskId: 'remote-1', status: 'working' } : params['requestState'] === undefined ? { resultType: 'input_required', requestState: 'sealed-state', inputRequests: { consent: { method: 'elicitation/create', params: { message: 'confirm' } } } } : { content: [{ type: 'text', text: 'remote-done' }], structuredContent: { answer: this.answer }, isError: false };
    } else if (message.method === 'tasks/get') {
      this.gets += 1;
      result = { taskId: 'remote-1', status: this.state, inputRequests: { answer: { prompt: 'Confirm task' } }, ...(this.state === 'completed' ? { result: { content: [{ type: 'text', text: 'remote-done' }], structuredContent: { answer: this.answer }, isError: false } } : {}) };
    } else if (message.method === 'tasks/update') {
      this.updates += 1; this.state = 'completed';
      expect(params['inputResponses']).toEqual({ answer: 'yes' });
      result = {};
    } else if (message.method === 'tasks/cancel') { this.state = 'cancelled'; result = { taskId: 'remote-1', status: this.state }; }
    else result = {};
    const response: RpcMessage = { jsonrpc: '2.0', id: message.id, result: { resultType: 'complete', ...(result as Record<string, unknown>) } };
    queueMicrotask(() => this.onmessage?.(response));
  }
}

const roots: string[] = []; const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanups.splice(0)) await close(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

it.each(['task', 'mrtr'] as const)('SDK 经真实 HTTP 驱动 %s 并挂起、回填和恢复内核', async (mode) => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-task-http-')); roots.push(root);
  let status: McpTaskRecord['status'] = 'input_required'; let creates = 0; let updates = 0;
  const snapshot = (): McpTaskRecord => ({ taskId: 'http-task', status, pollIntervalMs: 1, ...(status === 'input_required' ? { inputRequests: { answer: { method: 'elicitation/create', params: { message: 'confirm' } } } } : {}), ...(status === 'completed' ? { result: { content: [{ type: 'text', text: 'http-completed' }], isError: false } } : {}) });
  const tasks: McpTaskPort = { accepts: () => true, create: async () => { creates += 1; return snapshot(); }, get: async () => snapshot(), update: async (_id, responses) => { expect(responses).toEqual({ answer: { action: 'accept', content: { approved: true } } }); updates += 1; status = 'completed'; return snapshot(); }, cancel: async () => { status = 'cancelled'; return snapshot(); } };
  const inputRequired: McpInputRequiredPort = { name: 'strict-mrtr', evaluate: async (evaluation) => {
    if (evaluation.inputResponses === undefined) return { kind: 'input_required', inputRequests: { answer: { method: 'elicitation/create', params: { mode: 'form', message: 'confirm', requestedSchema: { type: 'object', properties: { approved: { type: 'boolean' } }, required: ['approved'] } } } }, state: { phase: 'confirm' } };
    expect(evaluation.inputResponses).toEqual({ answer: { action: 'accept', content: { approved: true } } });
    return { kind: 'respond', output: 'http-completed' };
  } };
  const server = new McpHttpServer({ tools: { name: 'remote', list: () => [{ name: 'deferred', description: 'Deferred', parameters: { type: 'object', properties: {} } }], execute: async () => { throw new Error('挂起工具不能走同步出口'); } }, context: { sessionId: 'remote', workspaceRoot: root }, ...(mode === 'task' ? { tasks } : { inputRequired }) }, { host: '127.0.0.1', port: 0 }, testHost);
  const address = await server.listen(); cleanups.push(() => server.close());
  const client = await SdkMcpClientAdapter.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${String(address.port)}/mcp`)), { clientName: 'kernel', clientVersion: '1', host: testHost });
  const registry = new RegistryToolPort();
  const gateway = new McpGateway({ host: testHost, registry, context: { sessionId: 'bootstrap', workspaceRoot: root }, servers: [{ name: 'wired', command: 'local-http' }], connector: { connect: async () => ({ client, info: await client.initialize(), close: () => client.close() }) } });
  expect((await gateway.connectAll())[0]?.tools).toEqual(['wired__deferred']);
  let turn = 0;
  const kernel = await AttestKernel.create({ workspaceRoot: root, riskAcknowledgement: 'unsafe-adapter-combination', model: { name: 'scripted', generate: async () => ++turn === 1 ? { toolCalls: [{ id: 'http-call', name: 'wired__deferred', arguments: {} }] } : { text: 'done' } }, sandbox: new PassthroughSandbox(), approvals: { name: 'allow', permitsEverything: true, decide: async () => 'allow' }, receipts: false, maxSteps: 3, config: { extraTools: [{ definition: registry.list()[0]!, handler: (call, context) => registry.execute(call, context) }] } });
  cleanups.push(async () => { await kernel.close(); gateway.close(); });
  const first = await kernel.runTask('defer'); expect(first.interrupted, JSON.stringify(first.events.filter((event) => event.type === 'tool_result').map((event) => event.payload))).toBe(true);
  const pending = first.pendingRequests![0]!;
  expect(pending.kind).toBe(mode === 'task' ? 'task_input' : 'question');
  const result = await kernel.resumeSuspended(first.sessionId, [{ requestId: pending.requestId, resumeToken: pending.resumeToken, action: 'override', overrideArgs: { inputResponses: { answer: { action: 'accept', content: { approved: true } } } } }]);
  expect(result.events.some((event) => event.type === 'tool_result' && JSON.stringify(event.payload).includes('http-completed'))).toBe(true);
  expect(creates).toBe(mode === 'task' ? 1 : 0); expect(updates).toBe(mode === 'task' ? 1 : 0);
});

it('最新版 SDK 服务端 → SDK 客户端 → Gateway → 模型工具回合实际互通', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-sdk-loop-')); roots.push(root);
  const seen: string[] = [];
  const remote = new SdkMcpServerAdapter({
    name: 'remote', list: () => [{ name: 'echo', description: 'Echo value', parameters: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'] } }],
    execute: async (call) => { seen.push(String(call.arguments['value'])); return { callId: call.id, ok: true, output: `actual:${String(call.arguments['value'])}` }; },
  }, { name: 'remote', version: '1' });
  const handler = createMcpHandler(() => remote.createMcpServer(), { legacy: 'reject' });
  const client = await SdkMcpClientAdapter.connect(new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), { fetch: (url, init) => handler.fetch(new Request(url, init)) }), { clientName: 'kernel', clientVersion: '1', host: testHost });
  const registry = new RegistryToolPort();
  const gateway = new McpGateway({ host: testHost, registry, context: { sessionId: 'bootstrap', workspaceRoot: root }, servers: [{ name: 'wired', command: 'in-process-sdk' }], connector: { connect: async () => ({ client, info: await client.initialize(), close: () => client.close() }) } });
  expect((await gateway.connectAll())[0]?.tools).toEqual(['wired__echo']);
  let turn = 0;
  const kernel = await AttestKernel.create({ workspaceRoot: root, riskAcknowledgement: 'unsafe-adapter-combination', model: { name: 'scripted', generate: async () => ++turn === 1 ? { toolCalls: [{ id: 'actual', name: 'wired__echo', arguments: { value: 'kernel' } }] } : { text: 'done' } }, sandbox: new PassthroughSandbox(), approvals: { name: 'allow', permitsEverything: true, decide: async () => 'allow' }, receipts: false, maxSteps: 3, config: { extraTools: [{ definition: registry.list()[0]!, handler: (call, context) => registry.execute(call, context) }] } });
  cleanups.push(async () => { await kernel.close(); gateway.close(); await handler.close(); });
  const result = await kernel.runTask('echo');
  expect(seen).toEqual(['kernel']);
  expect(result.events.some((event) => event.type === 'tool_result' && JSON.stringify(event.payload).includes('actual:kernel'))).toBe(true);
});

it.each([{ mode: 'task', invalid: false }, { mode: 'mrtr', invalid: false }, { mode: 'task', invalid: true }] as const)('真实 SDK $mode → 内核恢复，outputSchema 反例=$invalid', async ({ mode, invalid }) => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-sdk-task-')); roots.push(root);
  const transport = new TaskTransport(mode, invalid ? 42 : 'yes'); let generations = 0;
  const create = async () => {
    const client = await SdkMcpClientAdapter.connect(transport as unknown as SdkTransport, { clientName: 'kernel-test', clientVersion: '1', timeoutMs: 2000, host: testHost });
    const registry = new RegistryToolPort();
    const gateway = new McpGateway({ host: testHost, registry, context: { sessionId: 'bootstrap', workspaceRoot: root }, servers: [{ name: 'wired', command: 'local-fixture' }], allowedServers: ['wired'], connector: { connect: async () => ({ client, info: await client.initialize(), close: () => client.close() }) } });
    const connected = await gateway.connectAll();
    expect(registry.list(), JSON.stringify(connected)).toHaveLength(1);
    const name = gateway.bridgedTools()[0]!;
    const kernel = await AttestKernel.create({ workspaceRoot: root, riskAcknowledgement: 'unsafe-adapter-combination', model: { name: 'scripted', generate: async () => ++generations === 1 ? { toolCalls: [{ id: 'remote-call', name, arguments: { value: 'original' } }] } : { text: 'done' } }, storage: new JsonlStorage(join(root, 'sessions')), sandbox: new PassthroughSandbox(), approvals: { name: 'allow', permitsEverything: true, decide: async () => 'allow' }, receipts: false, maxSteps: 3, config: { extraTools: [{ definition: registry.list()[0]!, handler: (call, context) => registry.execute(call, context) }] } });
    const close = async () => { await kernel.close(); gateway.close(); }; cleanups.push(close);
    return { kernel, close };
  };
  const first = await create(); const suspended = await first.kernel.runTask('Read deferred result');
  expect(suspended.interrupted, JSON.stringify(suspended.events.filter((event) => event.type === 'tool_result').map((event) => event.payload))).toBe(true); expect(transport.calls).toBe(1);
  const pending = suspended.pendingRequests![0]!;
  expect(pending.kind).toBe(mode === 'task' ? 'task_input' : 'question');
  await first.close(); const second = await create();
  const [unresolved] = second.kernel.agent.pendingEffects(suspended.sessionId);
  expect(unresolved?.callId).toBe(pending.requestId);
  await expect(second.kernel.agent.reconcileEffect(suspended.sessionId, {
    ...unresolved!, outcome: 'succeeded',
  })).rejects.toMatchObject({ code: 'CONFLICT' });
  const inputResponses = mode === 'task' ? { answer: 'yes' } : { consent: { accept: true, content: 'reviewed' } };
  const result = await second.kernel.resumeSuspended(suspended.sessionId, [{ requestId: pending.requestId, resumeToken: pending.resumeToken, action: 'override', overrideArgs: { inputResponses } }]);
  expect(result.interrupted).not.toBe(true);
  expect(second.kernel.agent.pendingEffects(suspended.sessionId)).toEqual([]);
  expect(result.events.some((event) => event.type === 'tool_result' && JSON.stringify(event.payload).includes(invalid ? 'outputSchema' : 'remote-done'))).toBe(true);
  expect(transport.calls).toBe(mode === 'task' ? 1 : 2);
  if (mode === 'task') { expect(transport.gets).toBeGreaterThanOrEqual(2); expect(transport.updates).toBe(1); }
});
