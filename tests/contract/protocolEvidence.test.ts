import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, onTestFinished, test, vi } from 'vitest';
import { AttestKernel, ConfigFactory, MemoryStorage, MockModel, Runtime, type SessionEvent } from '../../src/index.ts';
import { AutoApproval, PassthroughSandbox, type ToolPort } from '../../src/index.ts';
import { AdapterCombinationGuard, A2aProtocol } from '../../src/embed.ts';
import { McpHttpAssembly } from '../../src/mcp.ts';
import { AgUiEventStream, type AgUiEvent } from '../../src/agui.ts';

const workspace = async () => {
  const root = await mkdtemp(join(tmpdir(), 'protocol-contract-'));
  vi.stubEnv('ATTESTKERN_HOME', join(root, 'home'));
  onTestFinished(async () => {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  return root;
};

const rpc = async (url: string, method: string, params: object, headers: Record<string, string>) => {
  const response = await fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', ...headers },
    body: JSON.stringify({ id: 1, jsonrpc: '2.0', method, params }), signal: AbortSignal.timeout(10_000),
  });
  return await response.json() as { result?: Record<string, unknown>; error?: { code: number } };
};

test.each([false, true])('R44 MCP 真实 HTTP 发现、版本、调用和拒绝与可选后端一致 enabled=%s', async enabled => {
  const workspaceRoot = await workspace();
  const runtime = await Runtime.createRuntime(ConfigFactory.build({
    workspaceRoot, maxSteps: 2, model: new MockModel(), storage: new MemoryStorage(),
  }));
  const server = McpHttpAssembly.create(runtime, {
    workspaceRoot, http: { host: '127.0.0.1', port: 0 },
    ...(enabled && {
      resources: {
        name: 'fixture', list: async () => [{ name: 'doc', uri: 'doc://a' }],
        templates: async () => [{ name: 'doc', uriTemplate: 'doc://{id}' }],
        read: async (uri: string) => ({ uri, text: 'content' }),
      },
      prompts: {
        name: 'fixture', list: async () => [{ name: 'guide' }], get: async () => 'guide text',
      },
    }),
  });
  try {
    const address = await server.listen();
    const url = 'http://127.0.0.1:' + address.port + '/mcp';
    const call = (method: string, params: { name?: string; uri?: string; taskId?: string } = {}, version = '2026-07-28') =>
      rpc(url, method, {
        ...params, ...(version && { _meta: {
          'io.modelcontextprotocol/protocolVersion': version, 'io.modelcontextprotocol/clientCapabilities': {},
        } }),
      }, {
        'mcp-method': method, ...(version && { 'mcp-protocol-version': version }),
        ...((params.name || params.uri || params.taskId) && { 'mcp-name': (params.name ?? params.uri ?? params.taskId)! }),
      });
    const discovery = await call('server/discover');
    assert.deepEqual(discovery.result?.['supportedVersions'], ['2026-07-28']);
    const caps = discovery.result?.['capabilities'];
    assert.ok(caps && typeof caps === 'object' && 'tools' in caps);
    assert.equal('prompts' in caps, enabled);
    assert.equal('resources' in caps, enabled);
    assert.equal((await call('tools/list', {}, '')).error?.code, -32602);
    assert.equal((await call('tools/list', {}, '2025-06-18')).error?.code, -32022);
    assert.ok(Array.isArray((await call('tools/list')).result?.['tools']));
    for (const method of [
      'unknown', 'initialize', 'ping', 'completion/complete', 'resources/subscribe', 'resources/unsubscribe',
      'skills/list', 'skills/get',
    ]) assert.equal((await call(method)).error?.code, -32601, method);
    for (const method of ['tasks/get', 'tasks/update', 'tasks/cancel']) {
      assert.equal((await call(method)).error?.code, -32020);
      assert.equal((await call(method, { taskId: 'test' })).error?.code, -32601);
    }
    for (const name of ['test_simple_text', 'test_streaming_elicitation', 'test_missing_capability',
      'test_logging_tool', 'test_trigger_tool_change']) {
      assert.equal((await call('tools/call', { name })).error?.code, -32601, name);
    }
    for (const [method, args, result] of [
      ['resources/list', {}, { resources: [{ name: 'doc' }] }],
      ['resources/templates/list', {}, { resourceTemplates: [{ uriTemplate: 'doc://{id}' }] }],
      ['resources/read', { uri: 'doc://a' }, { contents: [{ uri: 'doc://a', text: 'content' }] }],
      ['prompts/list', {}, { prompts: [{ name: 'guide' }] }],
      ['prompts/get', { name: 'guide' }, { messages: [{ content: { text: 'guide text' } }] }],
    ] as const) {
      const reply = await call(method, args);
      if (enabled) expect(reply.result).toMatchObject(result);
      else assert.equal(reply.error?.code, -32601, method);
    }
  } finally {
    await server.close();
    await runtime.dispose?.();
  }
});

test('R44 MCP 单次 HTTP 工具调用不支持按客户端 ID 取消，通知无回包且业务只完成一次', async () => {
  const workspaceRoot = await workspace();
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const events: string[] = [];
  const tools: ToolPort = {
    name: 'probe-toolset',
    list: () => [{ name: 'probe_tool', description: '测试调用', parameters: { type: 'object', properties: {} } }],
    execute: async call => {
      events.push('start');
      started.resolve();
      await release.promise;
      events.push('end');
      return { callId: call.id, ok: true, output: 'completed' };
    },
  };
  const runtime = await Runtime.createRuntime(ConfigFactory.build({
    workspaceRoot, maxSteps: 2, model: new MockModel(), storage: new MemoryStorage(), tools,
    approvals: new AutoApproval(), sandbox: new PassthroughSandbox(), riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
  }));
  const server = McpHttpAssembly.create(runtime, { workspaceRoot, http: { host: '127.0.0.1', port: 0 }, tools });
  try {
    const address = await server.listen();
    const url = 'http://127.0.0.1:' + address.port + '/mcp';
    const version = '2026-07-28';
    const _meta = { 'io.modelcontextprotocol/protocolVersion': version, 'io.modelcontextprotocol/clientCapabilities': {} };
    const pending = rpc(url, 'tools/call', { name: 'probe_tool', arguments: {}, _meta }, {
      'mcp-protocol-version': version, 'mcp-method': 'tools/call', 'mcp-name': 'probe_tool',
    });
    const notify = async () => {
      const method = 'notifications/cancelled';
      const response = await fetch(url, {
        method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json',
          'mcp-protocol-version': version, 'mcp-method': method },
        body: JSON.stringify({ jsonrpc: '2.0', method, params: { requestId: 1, _meta } }),
        signal: AbortSignal.timeout(10_000),
      });
      assert.equal(response.status, 202);
      assert.equal(await response.text(), '');
    };
    try {
      assert.equal(await Promise.race([started.promise, pending]), undefined);
      await notify();
      assert.deepEqual(events, ['start']);
    } finally {
      release.resolve();
      expect(await pending).toMatchObject({ id: 1, result: { content: [{ text: 'completed' }] } });
    }
    await notify();
    assert.deepEqual(events, ['start', 'end']);
  } finally {
    await server.close();
    await runtime.dispose?.();
  }
});

test('R44 A2A 真实卡片、版本、四项任务操作及所有已识别可选方法的拒绝码一致', async () => {
  const workspaceRoot = await workspace();
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const generate = vi.fn(async () => { started.resolve(); await release.promise; return { text: 'late' }; });
  const kernel = await AttestKernel.create({
    workspaceRoot, model: { name: 'delayed', generate }, storage: new MemoryStorage(),
    receipts: false, telemetry: false, workbench: false,
  });
  try {
    const server = await kernel.serveA2a({ port: 0 });
    const card = await fetch(new URL('/.well-known/agent-card.json', server.url));
    expect(await card.json()).toMatchObject({
      capabilities: { streaming: false, pushNotifications: false, extendedAgentCard: false },
    });
    const call = (method: string, params = {}, version = '1.0') =>
      rpc(server.url, method, params, version ? { 'A2A-Version': version } : {});
    for (const version of ['', '0.3']) assert.equal((await call('SendMessage', {}, version)).error?.code, -32009);
    assert.equal((await call('message/send')).error?.code, -32601);
    for (const method of A2aProtocol.knownMethods()) {
      if (['SendMessage', 'GetTask', 'ListTasks', 'CancelTask'].includes(method)) continue;
      assert.equal((await call(method)).error?.code, method.includes('PushNotification') ? -32003 : -32004);
    }
    assert.equal(generate.mock.calls.length, 0);
    const sent = await call('SendMessage', {
      configuration: { returnImmediately: true },
      message: { messageId: 'u', role: 'ROLE_USER', parts: [{ text: 'probe' }] },
    });
    const task = sent.result?.['task'];
    assert.ok(task && typeof task === 'object' && 'id' in task, JSON.stringify(sent));
    const id = task.id;
    await started.promise;
    expect((await call('ListTasks')).result).toMatchObject({ tasks: [{ id }] });
    expect((await call('CancelTask', { id })).result).toMatchObject({ status: { state: 'TASK_STATE_CANCELED' } });
    release.resolve();
    await vi.waitFor(() => assert.equal(kernel.activeTurnId(String(id)), undefined));
    assert.equal((await call('CancelTask', { id })).error?.code, -32002);
    expect((await call('GetTask', { id })).result).toMatchObject({ id, status: { state: 'TASK_STATE_CANCELED' } });
    assert.equal(generate.mock.calls.length, 1);
  } finally {
    release.resolve();
    await kernel.close();
  }
});

test.each(['before', 'during', 'after'])('R44 AG-UI 请求在 %s 取消只有一个终态，事件源有界释放', async phase => {
  const controller = new AbortController();
  let opened = 0;
  let disposed = 0;
  const source = {
    async *[Symbol.asyncIterator](): AsyncGenerator<SessionEvent> {
      opened++;
      try {
        for (const id of ['first', 'late']) {
          yield { id, type: 'assistant', sessionId: 's', timestamp: '2026-12-30', payload: { content: id } };
          if (phase === 'during') controller.abort();
        }
      } finally { disposed++; }
    },
  };
  if (phase === 'before') controller.abort();
  const events: AgUiEvent[] = [];
  const stream = new AgUiEventStream({ threadId: 's', runId: 'run' });
  for await (const event of stream.run(source, controller.signal)) events.push(event);
  if (phase === 'after') controller.abort();
  const terminal = events.filter(event => event.type === 'RUN_FINISHED' || event.type === 'RUN_ERROR');
  assert.deepEqual(terminal, [events.at(-1)]);
  assert.equal(opened, phase === 'before' ? 0 : 1);
  assert.equal(disposed, opened);
  if (phase === 'after') assert.equal(terminal[0]?.type, 'RUN_FINISHED');
  else {
    expect(terminal[0]).toMatchObject({ type: 'RUN_ERROR', code: 'CANCELLED' });
    assert.doesNotMatch(JSON.stringify(events), /late/u);
  }
});

test.each(['abort', 'incomplete', 'error'])('R44 AG-UI 工具等待结果时 %s，事件源关闭异常也只产生一次终态', async mode => {
  const controller = new AbortController();
  const waiting = Promise.withResolvers<void>();
  const delayed = Promise.withResolvers<IteratorResult<SessionEvent>>();
  const cleanup = vi.fn(async (): Promise<IteratorResult<SessionEvent>> => {
    throw new Error('return failed');
  });
  let calls = 0;
  const source: AsyncIterable<SessionEvent> = {
    [Symbol.asyncIterator]: () => ({
      next: async () => {
        if (++calls === 1) return { done: false, value: {
          id: 'e', type: 'tool_call', sessionId: 's', timestamp: '2026-12-30',
          payload: { name: 'probe', callId: 'pending', arguments: {} },
        } };
        waiting.resolve();
        return delayed.promise;
      },
      return: cleanup,
    }),
  };
  const stream = new AgUiEventStream({ threadId: 's', runId: 'run' });
  const events: AgUiEvent[] = [];
  const collect = async () => {
    for await (const event of stream.run(source, controller.signal)) events.push(event);
  };
  const collected = collect();
  await waiting.promise;
  if (mode === 'abort') controller.abort();
  else if (mode === 'error') delayed.reject(new Error('read failed'));
  else delayed.resolve({ done: true, value: undefined });
  await collected;
  delayed.resolve({ done: true, value: undefined });
  assert.equal(cleanup.mock.calls.length, mode === 'incomplete' ? 0 : 1);
  assert.deepEqual(events.map(e => e.type), [
    'RUN_STARTED', 'STEP_STARTED', 'TOOL_CALL_START', 'TOOL_CALL_ARGS', 'TOOL_CALL_END',
    'ACTIVITY_SNAPSHOT', 'TOOL_CALL_RESULT', 'ACTIVITY_DELTA', 'STEP_FINISHED', 'RUN_ERROR',
  ]);
  expect(events[6]).toMatchObject({ toolCallId: 'pending', content: '未收到工具结果，执行状态未知' });
  expect(events.at(-1)).toMatchObject({ code: mode === 'abort' ? 'CANCELLED' : 'RUN_ERROR' });
  assert.equal(calls, 2);
});
