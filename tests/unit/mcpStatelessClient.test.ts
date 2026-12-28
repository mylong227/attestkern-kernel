/**
 * MCP 2026-07-28 无状态客户端判据（2026-11-08 闭环）。
 *
 * 背景：服务端 v2（`server/discover` / MRTR / subscriptions/listen）已有
 * `mcpServeWiring` / `mcpMrtrWiring` 判据，但客户端 `McpStatelessClient` 全仓零直接测试。
 * 本文件锁住「每请求 `_meta` → discover → tools → MRTR 重试 → 订阅 ack/通知 → 关闭」，
 * 并钉死无 inputHandler / 错误响应 / 关闭后请求的 fail-closed 语义。
 */
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { test, vi } from 'vitest';

import type { RpcMessage } from '../../src/contracts/server/jsonRpc.ts';
import type { McpInputHandler } from '../../src/contracts/ports/mcp/mcpInputHandler.ts';
import type { Transport } from '../../src/contracts/ports/server/transport.ts';
import { McpProtocol } from '../../src/protocols/mcp/mcpProtocol.ts';
import { McpStatelessClient } from '../../src/protocols/mcp/mcpStatelessClient.ts';
import type { TaintAttestation } from '../../src/contracts/ports/security/contextTaint/taintAttestation.ts';

/** 一条出站请求（测试断言用）。 */
interface SentRequest {
  readonly id: number;
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

/** 内存 MCP 传输：记录出站、允许测试注入入站消息。 */
class FakeMcpTransport implements Transport {
  /** 已发送消息。 */
  public readonly sent: RpcMessage[] = [];
  /** 入站回调。 */
  private listener: ((message: RpcMessage) => void) | undefined;
  /** 非空时 send 直接抛出，模拟传输层故障。 */
  public failure: unknown;

  /** @param message 出站消息。 */
  public send(message: RpcMessage): void {
    if (this.failure !== undefined) throw this.failure;
    this.sent.push(message);
  }

  /** @param callback 入站回调。 */
  public onMessage(callback: (message: RpcMessage) => void): void {
    this.listener = callback;
  }

  /**
   * 注入一条入站消息。
   * @param message 入站消息。
   */
  public emit(message: RpcMessage): void {
    this.listener?.(message);
  }

  /**
   * 取最后一条请求。
   * @returns 请求；没有则为 undefined。
   */
  public lastRequest(): SentRequest | undefined {
    const request = [...this.sent].reverse().find((message) => 'method' in message);
    if (request === undefined || !('id' in request) || typeof request.id !== 'number') {
      return undefined;
    }
    return {
      id: request.id,
      method: request.method,
      ...('params' in request && typeof request.params === 'object' && request.params !== null
        ? { params: request.params as Record<string, unknown> }
        : {}),
    };
  }

  /**
   * 取指定方法的全部请求。
   * @param method 方法名。
   * @returns 请求列表。
   */
  public requestsOf(method: string): SentRequest[] {
    return this.sent
      .filter((message) => 'method' in message && message.method === method)
      .map((message) => {
        if (!('method' in message)) {
          throw new Error(`响应不是请求：${method}`);
        }
        if (!('id' in message) || typeof message.id !== 'number') {
          throw new Error(`请求缺少数字 id：${method}`);
        }
        return {
          id: message.id,
          method: message.method,
          ...('params' in message && typeof message.params === 'object' && message.params !== null
            ? { params: message.params as Record<string, unknown> }
            : {}),
        };
      });
  }

  /**
   * 注入一条成功响应。
   * @param id 请求 id。
   * @param result 结果。
   */
  public respond(id: number, result: unknown): void {
    this.emit({ jsonrpc: '2.0', id, result });
  }
}

/** 等待条件成立（轮询微任务；超时即失败）。 */
const waitFor = async (condition: () => boolean, label: string): Promise<void> => {
  for (let index = 0; index < 100; index += 1) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error(`等待超时：${label}`);
};

test('[mcp-stateless] discover 是首个请求，且每请求 _meta 声明 2026-07-28/客户端信息', async () => {
  const transport = new FakeMcpTransport();
  const client = new McpStatelessClient({ transport, timeoutMs: 1_000 });
  const pending = client.initialize();
  const request = transport.lastRequest();
  assert.equal(request?.method, McpProtocol.METHOD_SERVER_DISCOVER);
  const meta = request?.params?.['_meta'] as Record<string, unknown> | undefined;
  assert.equal(meta?.[McpProtocol.META_PROTOCOL_VERSION], McpProtocol.PROTOCOL_VERSION_V2);
  assert.deepEqual(meta?.[McpProtocol.META_CLIENT_INFO], { name: 'attestkern', version: '0.2.0' });
  transport.respond(request?.id ?? 1, {
    protocolVersion: '2026-07-28',
    supportedVersions: ['2026-07-28'],
    capabilities: { tools: {} },
    serverInfo: { name: 'srv', version: '1.0.0' },
  });
  const info = await pending;
  assert.equal(info.protocolVersion, '2026-07-28');
  assert.deepEqual(info.serverInfo, { name: 'srv', version: '1.0.0' });
  client.close();
});

test('[mcp-stateless] tools/list 与 tools/call 解析结果', async () => {
  const transport = new FakeMcpTransport();
  const client = new McpStatelessClient({ transport, timeoutMs: 1_000 });
  const toolsPending = client.listTools();
  const listRequest = transport.lastRequest();
  transport.respond(listRequest?.id ?? 1, {
    tools: [{ name: 'echo', description: 'echo', inputSchema: { type: 'object' } }],
  });
  const tools = await toolsPending;
  assert.equal(tools.length, 1);
  assert.equal(tools[0]?.name, 'echo');

  const callPending = client.callTool('echo', { text: 'hi' });
  const callRequest = transport.lastRequest();
  assert.equal(callRequest?.method, McpProtocol.METHOD_TOOLS_CALL);
  assert.deepEqual(callRequest?.params?.['arguments'], { text: 'hi' });
  transport.respond(callRequest?.id ?? 2, {
    content: [{ type: 'text', text: 'ok' }],
  });
  assert.deepEqual(await callPending, { content: [{ type: 'text', text: 'ok' }], isError: false });
  client.close();
});

test('[mcp-stateless] MRTR input_required → inputHandler → 带 inputResponses/requestState 重试', async () => {
  const transport = new FakeMcpTransport();
  const handler: McpInputHandler = {
    resolve: async (requests) => requests.map((request) => ({ id: request.id, value: 'yes' })),
  };
  const client = new McpStatelessClient({ transport, timeoutMs: 1_000, inputHandler: handler });
  const pending = client.callTool('deploy', { target: 'prod' });
  const first = transport.lastRequest();
  transport.respond(first?.id ?? 1, {
    resultType: 'input_required',
    inputRequests: { confirm: { params: { prompt: '确认部署？' } } },
    requestState: 'state-1',
  });
  await waitFor(
    () => transport.requestsOf(McpProtocol.METHOD_TOOLS_CALL).length >= 2,
    'MRTR 第二次 tools/call',
  );
  const retry = transport.requestsOf(McpProtocol.METHOD_TOOLS_CALL)[1];
  assert.deepEqual(retry?.params?.['inputResponses'], {
    confirm: { action: 'accept', content: { answer: 'yes' } },
  });
  assert.equal(retry?.params?.['requestState'], 'state-1');
  transport.respond(retry?.id ?? 2, { content: [{ type: 'text', text: 'deployed' }] });
  assert.deepEqual(await pending, {
    content: [{ type: 'text', text: 'deployed' }],
    isError: false,
  });
  client.close();
});

test('[mcp-stateless] MRTR 无 inputHandler 时 fail-closed，不自动猜测', async () => {
  const transport = new FakeMcpTransport();
  const client = new McpStatelessClient({ transport, timeoutMs: 1_000 });
  const pending = client.callTool('deploy', {});
  const request = transport.lastRequest();
  transport.respond(request?.id ?? 1, {
    resultType: 'input_required',
    inputRequests: { confirm: { params: { prompt: '确认？' } } },
    requestState: 'state-2',
  });
  await assert.rejects(pending, /inputHandler/u);
  client.close();
});

test('[mcp-stateless] subscriptions/listen：ack → 通知回调 → close 发 cancelled', async () => {
  const transport = new FakeMcpTransport();
  const client = new McpStatelessClient({ transport, timeoutMs: 1_000 });
  const notifications: string[] = [];
  const pending = client.listen(
    { toolsListChanged: true },
    { onNotification: (notification) => notifications.push(notification.method ?? '') },
  );
  const request = transport.lastRequest();
  assert.equal(request?.method, McpProtocol.METHOD_SUBSCRIPTIONS_LISTEN);
  transport.emit({
    jsonrpc: '2.0',
    method: McpProtocol.NOTIFICATION_SUBSCRIPTIONS_ACKNOWLEDGED,
    params: {
      notifications: { toolsListChanged: true },
      _meta: { [McpProtocol.META_SUBSCRIPTION_ID]: request?.id ?? 1 },
    },
  });
  const subscription = await pending;
  assert.deepEqual(subscription.acknowledged, { toolsListChanged: true });
  transport.emit({
    jsonrpc: '2.0',
    method: 'notifications/tools/list_changed',
    params: { _meta: { [McpProtocol.META_SUBSCRIPTION_ID]: request?.id ?? 1 } },
  });
  assert.deepEqual(notifications, ['notifications/tools/list_changed']);
  subscription.close();
  const cancelled = transport.sent.find(
    (message) => 'method' in message && message.method === McpProtocol.NOTIFICATION_CANCELLED,
  );
  assert.ok(cancelled !== undefined, '关闭订阅必须发 notifications/cancelled');
  assert.equal((cancelled as { params?: { requestId?: number } }).params?.requestId, request?.id);
  client.close();
});

test('[mcp-stateless] CR5：错误响应带 CODE_JSONRPC_ERROR、超时带 CODE_TIMEOUT（网关据此不杀进程）', async () => {
  const transport = new FakeMcpTransport();
  const client = new McpStatelessClient({ transport, timeoutMs: 1_000 });
  const pendingError = client.listTools();
  transport.emit({
    jsonrpc: '2.0',
    id: transport.lastRequest()?.id ?? 1,
    error: { code: -32603, message: 'tool failed' },
  });
  await assert.rejects(pendingError, (error: unknown) => {
    assert.equal((error as { readonly mcpCode?: unknown }).mcpCode, McpProtocol.CODE_JSONRPC_ERROR);
    assert.equal((error as { readonly jsonRpcCode?: unknown }).jsonRpcCode, -32603);
    return true;
  });

  const slow = new McpStatelessClient({ transport: new FakeMcpTransport(), timeoutMs: 5 });
  await assert.rejects(slow.listTools(), (error: unknown) => {
    assert.equal((error as { readonly code?: unknown }).code, McpProtocol.CODE_TIMEOUT);
    return true;
  });
  client.close();
  slow.close();
});

test('[mcp-stateless] 关闭后拒绝新请求，并失败在途请求', async () => {
  const transport = new FakeMcpTransport();
  const client = new McpStatelessClient({ transport, timeoutMs: 1_000 });
  const pending = client.listTools();
  client.close();
  await assert.rejects(pending, /关闭/u);
  await assert.rejects(client.listTools(), /关闭/u);
});

test('[mcp-stateless] 错误响应转成可读异常；服务端反向请求明确 -32601', async () => {
  const transport = new FakeMcpTransport();
  const client = new McpStatelessClient({ transport, timeoutMs: 1_000 });
  const pending = client.listTools();
  const request = transport.lastRequest();
  transport.emit({
    jsonrpc: '2.0',
    id: request?.id ?? 1,
    error: { code: -32603, message: 'boom' },
  });
  await assert.rejects(pending, /MCP v2 错误 -32603: boom/u);

  transport.emit({
    jsonrpc: '2.0',
    id: 99,
    method: 'sampling/createMessage',
    params: {},
  });
  const rejection = transport.sent.find(
    (message) => !('method' in message) && message.id === 99,
  ) as { error?: { code?: number } } | undefined;
  assert.equal(rejection?.error?.code, -32601);
  client.close();
});

test('[mcp-stateless] resources/prompts/ping 映射到 v2 方法并归一结果', async () => {
  const transport = new FakeMcpTransport();
  const client = new McpStatelessClient({ transport, timeoutMs: 1_000 });

  const resources = client.listResources();
  let request = transport.lastRequest();
  assert.equal(request?.method, McpProtocol.METHOD_RESOURCES_LIST);
  transport.respond(request?.id ?? 1, {
    resources: [{ uri: 'file:///a', name: 'a', mimeType: 'text/plain' }],
  });
  assert.equal((await resources)[0]?.uri, 'file:///a');

  const read = client.readResource('file:///a');
  request = transport.lastRequest();
  assert.equal(request?.method, McpProtocol.METHOD_RESOURCES_READ);
  assert.equal(request?.params?.['uri'], 'file:///a');
  transport.respond(request?.id ?? 2, {
    contents: [{ uri: 'file:///a', mimeType: 'text/plain', text: 'hi' }],
  });
  assert.deepEqual(await read, { uri: 'file:///a', mimeType: 'text/plain', text: 'hi' });

  const prompts = client.listPrompts();
  request = transport.lastRequest();
  assert.equal(request?.method, McpProtocol.METHOD_PROMPTS_LIST);
  transport.respond(request?.id ?? 3, { prompts: [{ name: 'p', description: 'd' }] });
  assert.equal((await prompts)[0]?.name, 'p');

  const prompt = client.getPrompt('p', { x: '1' });
  request = transport.lastRequest();
  assert.equal(request?.method, McpProtocol.METHOD_PROMPTS_GET);
  assert.deepEqual(request?.params?.['arguments'], { x: '1' });
  transport.respond(request?.id ?? 4, {
    messages: [{ role: 'user', content: { type: 'text', text: 'hello' } }],
  });
  assert.equal(await prompt, 'hello');

  const alive = client.ping();
  request = transport.lastRequest();
  assert.equal(request?.method, McpProtocol.METHOD_SERVER_DISCOVER);
  transport.respond(request?.id ?? 5, {
    protocolVersion: '2026-07-28',
    supportedVersions: ['2026-07-28'],
    capabilities: {},
    serverInfo: { name: 'srv', version: '1.0.0' },
  });
  assert.equal(await alive, true);
  client.close();
});

test('mcp-stateless-client：callTool 把 CTA 信封写入 _meta.ctxIsolation', async () => {
  const transport = new FakeMcpTransport();
  const client = new McpStatelessClient({ transport });
  const attestation: TaintAttestation = {
    ctaVersion: '1.0',
    invocationId: 'call-1',
    parentTraceRef: 'call-1',
    systemPromptDigest: 'a'.repeat(64),
    dataPlaneMerkleRoot: 'b'.repeat(64),
    taintLatticeLevel: 'UNTRUSTED_INGESTED',
    toolEffectClass: 'STATE_MUTATING',
    iat: 1_760_000_000,
    exp: 1_760_000_060,
  };
  const pending = client.callTool('write_file', { path: 'a.ts' }, attestation);
  const request = transport.lastRequest();
  assert.equal(request?.method, McpProtocol.METHOD_TOOLS_CALL);
  const meta = request?.params?.['_meta'] as Record<string, unknown> | undefined;
  assert.deepEqual(meta?.[McpProtocol.META_CTX_ISOLATION], attestation);
  transport.respond(request?.id ?? 1, { content: [{ type: 'text', text: 'ok' }], isError: false });
  assert.equal((await pending).isError, false);
  client.close();
});

test('mcp-stateless-client：Tasks 结果映射与 getTask/updateTask/cancelTask', async () => {
  const transport = new FakeMcpTransport();
  const client = new McpStatelessClient({ transport });

  const call = client.callTool('slow', {});
  let request = transport.lastRequest();
  transport.respond(request?.id ?? 1, { resultType: 'task', taskId: 't1', status: 'working' });
  const callResult = await call;
  assert.equal(callResult.task?.taskId, 't1');
  assert.equal(callResult.task?.status, 'working');

  const get = client.getTask('t1');
  request = transport.lastRequest();
  assert.equal(request?.method, McpProtocol.METHOD_TASKS_GET);
  transport.respond(request?.id ?? 2, { resultType: 'task', taskId: 't1', status: 'completed', result: 'ok' });
  const got = await get;
  assert.equal(got?.status, 'completed');
  assert.equal(got?.result, 'ok');

  const update = client.updateTask('t1', { q1: 'yes' });
  request = transport.lastRequest();
  assert.equal(request?.method, McpProtocol.METHOD_TASKS_UPDATE);
  assert.deepEqual(request?.params?.['inputResponses'], { q1: 'yes' });
  transport.respond(request?.id ?? 3, { resultType: 'task', taskId: 't1', status: 'working' });
  assert.equal((await update)?.status, 'working');

  const cancel = client.cancelTask('t1');
  request = transport.lastRequest();
  assert.equal(request?.method, McpProtocol.METHOD_TASKS_CANCEL);
  transport.respond(request?.id ?? 4, { resultType: 'task', taskId: 't1', status: 'cancelled' });
  assert.equal((await cancel)?.status, 'cancelled');
  client.close();
});

test('mcp-stateless-client：waitForTask 经 tasks/get + tasks/update 驱动到终态', async () => {
  const transport = new FakeMcpTransport();
  const client = new McpStatelessClient({transport, timeoutMs: 1_000});
  const waiting = client.waitForTask('t-wait', {
    minPollMs: 1,
    maxWaitMs: 1_000,
    onInputRequired: async () => ({ answer: 'yes' }),
  });
  const getRequest = transport.lastRequest();
  assert.equal(getRequest?.method, McpProtocol.METHOD_TASKS_GET);
  transport.respond(getRequest?.id ?? 1, {
    taskId: 't-wait',
    status: 'input_required',
    inputRequests: { q: {} },
  });
  await waitFor(() => transport.requestsOf(McpProtocol.METHOD_TASKS_UPDATE).length === 1, 'tasks/update');
  const updateRequest = transport.requestsOf(McpProtocol.METHOD_TASKS_UPDATE)[0];
  transport.respond(updateRequest?.id ?? 2, { taskId: 't-wait', status: 'completed' });
  assert.equal((await waiting).status, 'completed');
  client.close();
});

test('mcp-stateless-client：AbortSignal 取消在途请求并清理 pending；已取消信号不再发送', async () => {
  const transport = new FakeMcpTransport();
  const client = new McpStatelessClient({ transport, timeoutMs: 10_000 });
  const controller = new AbortController();
  const pending = client.updateTask('t1', { q1: 'yes' }, controller.signal);
  controller.abort('user');
  await assert.rejects(pending, (error: unknown) =>
    error instanceof Error && error.name === 'CancelledError');
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  transport.respond(transport.lastRequest()!.id, { taskId: 't1', status: 'completed' });
  const sent = transport.sent.length;
  await assert.rejects(client.callTool('echo', {}, undefined, controller.signal), (error: unknown) =>
    error instanceof Error && error.name === 'CancelledError');
  assert.equal(transport.sent.length, sent, '已取消信号必须在发送前短路');
  client.close();
});

test('mcp-stateless-client：Skills 列表与按名获取', async () => {
  const transport = new FakeMcpTransport();
  const client = new McpStatelessClient({ transport });

  const list = client.listSkills();
  let request = transport.lastRequest();
  assert.equal(request?.method, McpProtocol.METHOD_SKILLS_LIST);
  transport.respond(request?.id ?? 1, {
    skills: [{ name: 'pdf', description: 'PDF' }],
  });
  assert.equal((await list)[0]?.name, 'pdf');

  const get = client.getSkill('pdf');
  request = transport.lastRequest();
  assert.equal(request?.method, McpProtocol.METHOD_SKILLS_GET);
  assert.equal(request?.params?.['name'], 'pdf');
  transport.respond(request?.id ?? 2, {
    name: 'pdf',
    description: 'PDF',
    instructions: 'read first',
  });
  assert.equal((await get)?.instructions, 'read first');
  client.close();
});

test('mcp-stateless-client：传输发送失败、未知响应与关闭后订阅均 fail-closed', async () => {
  const transport = new FakeMcpTransport();
  const client = new McpStatelessClient({ transport, timeoutMs: 1_000 });
  transport.emit({ jsonrpc: '2.0', id: 999, result: {} });

  transport.failure = new Error('offline');
  await assert.rejects(client.listTools(), /offline/u);
  assert.equal(await client.ping(), false);
  transport.failure = undefined;

  const fallback = client.readResource('file:///fallback');
  const request = transport.lastRequest();
  transport.respond(request?.id ?? 1, { uri: 7, mimeType: false, text: null });
  assert.deepEqual(await fallback, { uri: 'file:///fallback', text: '' });

  client.close();
  await assert.rejects(client.listen({ toolsListChanged: true }), (error: unknown) =>
    (error as { readonly code?: unknown }).code === 'NOT_READY');
});

test('mcp-stateless-client：send 非 Error 故障翻译为 NETWORK_ERROR，注册竞态取消清理 pending', async () => {
  const transport = new FakeMcpTransport();
  const client = new McpStatelessClient({ transport, timeoutMs: 1_000 });
  transport.failure = 'wire down';
  await assert.rejects(client.listTools(), (error: unknown) => {
    assert.equal((error as { readonly code?: unknown }).code, 'NETWORK_ERROR');
    assert.match(String((error as Error).message), /wire down/u);
    return true;
  });
  transport.failure = undefined;

  const controller = new AbortController();
  const sent = transport.sent.length;
  const attach = controller.signal.addEventListener.bind(controller.signal);
  vi.spyOn(controller.signal, 'addEventListener').mockImplementationOnce((event, listener, options) => {
    controller.abort('between-register-and-listener');
    attach(event, listener, options);
  });
  await assert.rejects(client.getTask('task-race', controller.signal), (error: unknown) =>
    error instanceof Error && error.name === 'CancelledError');
  assert.equal(transport.sent.length, sent);
  assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  client.close();
});
