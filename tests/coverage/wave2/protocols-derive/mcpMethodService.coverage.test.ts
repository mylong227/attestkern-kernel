/**
 * 覆盖率补测（wave2 / protocols-derive）：`McpMethodService` 方法表（经 `McpServer` 分发）。
 *
 * 传输是内存替身：断言「方法 → 响应」的协议可见结果（能力声明 / 错误码 / 结果形状）。
 */
import { testHost } from '../../../fixtures/testHost.ts';
import assert from 'node:assert/strict';
import { describe, test } from 'vitest';

import type { RpcMessage } from '../../../../src/contracts/server/jsonRpc.ts';
import type { Transport } from '../../../../src/contracts/ports/server/transport.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';
import type { McpTaskPort } from '../../../../src/contracts/ports/mcp/mcpTaskPort.ts';
import type { McpTaskRecord } from '../../../../src/contracts/ports/mcp/mcpTaskPort.ts';
import type { ResourcePort } from '../../../../src/contracts/ports/mcp/mcpServerOptions.ts';
import type { PromptPort } from '../../../../src/contracts/ports/mcp/mcpServerOptions.ts';
import type { McpInputRequiredPort } from '../../../../src/contracts/ports/mcp/mcpInputRequiredPort.ts';
import type { McpInputRequiredDecision } from '../../../../src/contracts/ports/mcp/mcpInputRequiredPort.ts';
import type { SkillRegistryPort } from '../../../../src/contracts/ports/skill/skillRegistryPort.ts';
import type { ToolGatePort } from '../../../../src/contracts/ports/runtime/toolGatePort.ts';
import { GatedToolPort } from '../../../../src/protocols/mcpBridge/gatedToolPort.ts';
import { McpServer } from '../../../../src/protocols/mcp/mcpServer.ts';
import { McpMethodService } from '../../../../src/protocols/mcp/mcpMethodService.ts';
import { McpCachePolicy } from '../../../../src/protocols/mcp/mcpCachePolicy.ts';
import { McpProtocol } from '../../../../src/protocols/mcp/mcpProtocol.ts';

/** 内存传输替身。 */
class CaptureTransport implements Transport {
  public readonly sent: RpcMessage[] = [];

  public send(message: RpcMessage): void {
    this.sent.push(message);
  }

  public onMessage(): void {}

  public last(): RpcMessage | undefined {
    return this.sent.at(-1);
  }
}

const context = { sessionId: 'mcp-methods', workspaceRoot: '.' };

const modernMeta = (): Record<string, unknown> => ({
  [McpProtocol.META_PROTOCOL_VERSION]: McpProtocol.PROTOCOL_VERSION_V2,
  [McpProtocol.META_CLIENT_CAPABILITIES]: { extensions: { [McpProtocol.EXTENSION_TASKS]: {} } },
});

test.each(['method', 'bridge'])('审批挂起期间取消 %s，审批随后通过也不能执行', async channel => {
  const controller = new AbortController();
  const approved = Promise.withResolvers<undefined>();
  const entered = Promise.withResolvers<void>();
  let executed = 0;
  let received: AbortSignal | undefined;
  const gate: ToolGatePort = { gate: async (_call, _session, signal) => {
    received = signal;
    entered.resolve();
    return approved.promise;
  } };
  const tools: ToolPort = {
    name: 'probe', list: () => [{ name: 'probe', description: 'probe', parameters: { type: 'object', properties: {} } }],
    execute: async call => { executed++; return { callId: call.id, ok: true, output: 'unexpected' }; },
  };
  const signal = controller.signal;
  const invoke = () => channel === 'bridge'
    ? new GatedToolPort(tools, gate).execute({ id: 'probe', name: 'probe', arguments: {} }, { ...context, signal })
    : new ServerFixture({ tools, gate }).methods.dispatch('tools/call', { name: 'probe' },
      { modern: true, clientCapabilities: {}, signal });
  const pending = invoke();
  await entered.promise;
  controller.abort();
  approved.resolve(undefined);
  await assert.rejects(async () => pending);
  assert.equal(received?.aborted, true);
  await assert.rejects(async () => invoke());
  assert.equal(executed, 0);
});

/** 覆盖 init 前绑定 server 的夹具（构造顺序：server 需要 transport）。 */
class ServerFixture {
  public readonly transport = new CaptureTransport();
  public readonly server: McpServer;
  public readonly methods: McpMethodService;
  public constructor(options: Partial<ConstructorParameters<typeof McpServer>[0]> = {}) {
    const tools: ToolPort = options.tools ?? {
      name: 'methods-tools',
      list: () => [
        { name: 'z-last', description: 'z', parameters: { type: 'object', properties: {} } },
        { name: 'a-first', description: 'a', parameters: { type: 'object', properties: {} } },
      ],
      execute: async (call) => ({ callId: call.id, ok: true, output: `out:${call.name}` }),
    };
    const serverOptions = {
      host: testHost,
      ...options,
      transport: this.transport,
      tools,
      context: options.context ?? context,
    };
    this.server = new McpServer(serverOptions);
    this.methods = new McpMethodService(serverOptions, { name: 'tests', version: '1' }, new McpCachePolicy(options.cache));
  }

  public async call(
    method: string,
    params: Record<string, unknown> = {},
    modern = true,
  ): Promise<Record<string, unknown>> {
    await this.server.handle({
      jsonrpc: '2.0',
      id: 1,
      method,
      params: modern ? { _meta: modernMeta(), ...params } : params,
    } as RpcMessage);
    return (this.transport.last() ?? {}) as Record<string, unknown>;
  }

  public errorCodeOf(reply: Record<string, unknown>): number | undefined {
    return (reply['error'] as { code?: number } | undefined)?.code;
  }
}

describe('MCP 可选宿主能力', () => {
  test('completion/complete 按声明处理提示与资源变量，拒绝错误引用和参数', async () => {
    const method = McpProtocol.METHOD_COMPLETION_COMPLETE;
    const absent = new ServerFixture();
    assert.equal(absent.errorCodeOf(await absent.call(method)), -32601);
    const seen: object[] = [];
    const server = new ServerFixture({ completions: { complete: async request => {
      seen.push(request);
      return { values: ['Paris'], total: 1, hasMore: false };
    } } });
    const argument = { name: 'city', value: 'P' };
    const ref = { type: 'ref/prompt', name: 'trip' };
    const template = { type: 'ref/resource', uri: 'data://{city}' };
    const context = { arguments: { country: 'France' } };
    const reply = await server.call(method, { ref, argument, context });
    assert.deepEqual((reply['result'] as Record<string, unknown>)['completion'], { values: ['Paris'], total: 1, hasMore: false });
    await server.call(method, { ref: template, argument });
    for (const invalid of [
      {}, { ref: {} }, { ref: { ...ref, name: '' } }, { ref: { ...template, uri: 42 } },
      { ref }, { ref, argument: {} }, { ref, argument: { ...argument, name: '' } },
      { ref, argument: { ...argument, value: 2 } }, { ref, argument, context: null },
      { ref, argument, context: { arguments: { a: 42 } } },
    ]) assert.equal(server.errorCodeOf(await server.call(method, invalid)), -32602);
    assert.deepEqual(seen, [{ ref, argument, context }, { ref: template, argument }]);
  });

  test('补全后端至多返回 100 个字符串，计数与分页类型必须有效', async () => {
    for (const bad of [
      { values: 'bad' }, { values: [2] }, { values: Array.from({ length: 101 }, () => 'x') },
      { values: [], total: 0.1 }, { values: ['a'], total: 0 }, { values: [], hasMore: 0 },
    ]) {
      const server = new ServerFixture({ completions: { complete: async () => bad as { values: string[] } } });
      const reply = await server.call('completion/complete', {
        ref: { type: 'ref/prompt', name: 'p' }, argument: { name: 'x', value: '' },
      });
      assert.equal(server.errorCodeOf(reply), -32603);
    }
  });

  test('资源区分二进制和缺失，提示和工具内容过滤宿主私有字段', async () => {
    const uri = 'fixture://image';
    const image = { type: 'image', mimeType: 'image/png', data: 'AQ==' } as const;
    const blob = { uri, mimeType: image.mimeType, blob: image.data };
    const audio = { ...image, type: 'audio', mimeType: 'audio/wav' } as const;
    const text = { type: 'text', text: 'ok' } as const;
    const resource = { type: 'resource', resource: { uri, text: 'embedded' } } as const;
    const server = new ServerFixture({
      resources: { name: 'r', list: async () => [], read: async id => id === uri ? { ...blob, local: true } : undefined },
      prompts: { name: 'p', list: async () => [], get: async () => [
        { role: 'user', content: { ...image, local: true } }, { role: 'assistant', content: resource },
      ] },
      toolContent: call => call.name === 'z-last' ? [text, image, audio, resource] : undefined,
    });
    const read = await server.call('resources/read', { uri });
    assert.deepEqual((read['result'] as Record<string, unknown>)['contents'], [blob]);
    const missing = await server.call('resources/read', { uri: 'fixture://missing' });
    assert.equal(server.errorCodeOf(missing), -32602);
    assert.deepEqual((missing['error'] as Record<string, unknown>)['data'], { uri: 'fixture://missing' });
    const list = await server.call('prompts/list');
    assert.equal(Object.hasOwn(list['result'] as object, 'nextCursor'), false);
    const prompt = await server.call('prompts/get', { name: 'p' });
    assert.deepEqual((prompt['result'] as Record<string, unknown>)['messages'], [
      { role: 'user', content: image }, { role: 'assistant', content: resource },
    ]);
    const result = await server.call('tools/call', { name: 'z-last' });
    assert.deepEqual((result['result'] as Record<string, unknown>)['content'], [text, image, audio, resource]);
    const fallback = await server.call('tools/call', { name: 'a-first' });
    assert.deepEqual((fallback['result'] as Record<string, unknown>)['content'], [{ type: 'text', text: 'out:a-first' }]);
  });

  test('提示重试绑定方法和参数，不能借用工具的签名状态', async () => {
    const ask: McpInputRequiredDecision = {
      kind: 'input_required', inputRequests: { field: { method: 'elicitation/create', params: {} } },
    };
    let decision = ask as McpInputRequiredDecision;
    const input = { name: 'input', evaluate: async () => decision };
    const server = new ServerFixture({
      prompts: { name: 'p', list: async () => [], get: async () => 'from port', inputRequired: input },
      inputRequired: input, requestStateSecret: 'same-key',
    });
    const name = 'a-first';
    const params = { name, _meta: { ...modernMeta(), [McpProtocol.META_CLIENT_CAPABILITIES]: { elicitation: {} } } };
    const first = await server.call('prompts/get', params);
    const requestState = (first['result'] as Record<string, unknown>)['requestState'];
    assert.equal(typeof requestState, 'string');
    const retry = { ...params, requestState, inputResponses: { field: { action: 'accept' } } };
    decision = { kind: 'respond', output: 'done' };
    assert.equal(server.errorCodeOf(await server.call('tools/call', retry)), -32602);
    assert.equal(server.errorCodeOf(await server.call('prompts/get', { ...retry, name: 'b' })), -32602);
    const complete = await server.call('prompts/get', retry);
    assert.deepEqual((complete['result'] as Record<string, unknown>)['messages'],
      [{ role: 'user', content: { type: 'text', text: 'done' } }]);
    decision = { kind: 'respond', isError: true, output: 'internal' };
    assert.equal(server.errorCodeOf(await server.call('prompts/get', retry)), -32602);
    decision = { kind: 'deny', message: 'internal' };
    assert.equal(server.errorCodeOf(await server.call('prompts/get', params)), -32602);
    decision = { kind: 'allow' };
    assert.match(JSON.stringify(await server.call('prompts/get', params)), /from port/u);
  });

  test('仅显式无状态查询接受白名单回答，未签名回答不得让工具执行', async () => {
    let decision: McpInputRequiredDecision = { kind: 'respond', output: 'answer' };
    const seen: unknown[] = [];
    const server = new ServerFixture({ inputRequired: {
      name: 'query',
      statelessInputKeys: name => name === 'a-first' ? ['value'] : [],
      evaluate: async ctx => { seen.push(ctx.inputResponses); return decision; },
    } });
    const params = { name: 'a-first', inputResponses: { value: 'word', approval: true } };
    const call = 'tools/call';
    assert.match(JSON.stringify(await server.call(call, params)), /answer/u);
    assert.equal(server.errorCodeOf(await server.call(call, { ...params, name: 'z-last' })), -32602);
    assert.equal(server.errorCodeOf(await server.call(call, { ...params, requestState: 'wrong' })), -32602);
    assert.equal(server.errorCodeOf(await server.call(call, params, false)), -32602);
    assert.deepEqual(seen, [{ value: 'word' }]);
    decision = { kind: 'allow' };
    assert.equal(server.errorCodeOf(await server.call(call, params)), -32602);
  });

  test('非法内容和超过字节上限的后端结果不发给客户端', async () => {
    for (const value of [
      { uri: 0 }, { uri: '' }, { uri: 'a', mimeType: 1, text: 'a' }, { uri: 'a', text: 'a', blob: 'YQ==' },
      { uri: 'a', blob: 22 }, { uri: 'a', blob: '%' }, { uri: 'a', text: 'x'.repeat(McpMethodService.MAX_RESULT_BYTES) },
    ]) {
      const server = new ServerFixture({ resources: { name: 'r', list: async () => [],
        read: async () => value as { uri: string; text: string } } });
      assert.equal(server.errorCodeOf(await server.call('resources/read', { uri: 'r' })), -32603);
    }
    for (const content of [
      { type: 'image', data: '%' }, { type: 'audio', data: 'AQ==' },
      { type: 'audio', data: 'AQ==', mimeType: 'image/png' }, { type: 'text', text: 42 }, { type: 'other' },
    ]) {
      const server = new ServerFixture({ toolContent: () => [content as unknown as { type: 'text'; text: string }] });
      assert.equal(server.errorCodeOf(await server.call('tools/call', { name: 'z-last' })), -32603);
    }
    const server = new ServerFixture({ prompts: { name: 'p', list: async () => [],
      get: async () => [{ role: 'system' as 'user', content: { type: 'text', text: 'unexpected' } }] } });
    assert.equal(server.errorCodeOf(await server.call('prompts/get', { name: 'p' })), -32603);
  });
});

describe('McpMethodService：握手与工具', () => {
  test('initialize / discover：能力按注入后端声明，skills/tasks 扩展位出现', async () => {
    const skills = { list: () => [], get: () => undefined } as unknown as SkillRegistryPort;
    const tasks = {
      accepts: () => false,
      create: async () => taskRecord,
      get: async () => undefined,
      update: async () => undefined,
      cancel: async () => undefined,
    };
    const fixture = new ServerFixture({
      resources: { name: 'r', list: async () => [], read: async (uri) => ({ uri, text: '' }) },
      prompts: { name: 'p', list: async () => [], get: async () => '' },
      skills,
      tasks,
      extensions: { 'x/ext': { version: '2' } },
    });
    assert.equal(fixture.errorCodeOf(await fixture.call(McpProtocol.METHOD_INITIALIZE)), McpProtocol.ERROR_METHOD_NOT_FOUND);
    const initialized = await fixture.call(McpProtocol.METHOD_SERVER_DISCOVER);
    const result = initialized['result'] as {
      capabilities: { resources?: unknown; prompts?: unknown; extensions: Record<string, unknown> };
    };
    assert.ok(result.capabilities.resources !== undefined);
    assert.ok(result.capabilities.prompts !== undefined);
    assert.deepEqual(result.capabilities.extensions['x/ext'], { version: '2' });
    assert.deepEqual(result.capabilities.extensions[McpProtocol.EXTENSION_SKILLS], { version: '1' });
    assert.deepEqual(result.capabilities.extensions[McpProtocol.EXTENSION_TASKS], { version: '1' });
    const discovered = await fixture.call(McpProtocol.METHOD_SERVER_DISCOVER);
    const discoverResult = discovered['result'] as { supportedVersions: string[]; ttlMs: number };
    assert.deepEqual(discoverResult.supportedVersions, [...McpProtocol.SUPPORTED_VERSIONS]);
    assert.equal(typeof discoverResult.ttlMs, 'number');
    const bare = new ServerFixture();
    const bareInit = await bare.call(McpProtocol.METHOD_SERVER_DISCOVER);
    const bareCapabilities = (bareInit['result'] as { capabilities: Record<string, unknown> }).capabilities;
    assert.equal(bareCapabilities['resources'], undefined);
    assert.equal(bareCapabilities['prompts'], undefined);
    assert.deepEqual(bareCapabilities['extensions'], {});
    const unknown = await fixture.call('no/such');
    assert.equal(fixture.errorCodeOf(unknown), McpProtocol.ERROR_METHOD_NOT_FOUND);
  });

  test('ping：最新版不提供旧心跳方法', async () => {
    const fixture = new ServerFixture();
    const legacyReply = await fixture.call(McpProtocol.METHOD_PING);
    assert.equal(fixture.errorCodeOf(legacyReply), McpProtocol.ERROR_METHOD_NOT_FOUND);
    const modern = await fixture.call(McpProtocol.METHOD_PING, {}, true);
    assert.equal(fixture.errorCodeOf(modern), McpProtocol.ERROR_METHOD_NOT_FOUND);
  });

  test('tools/list：名字升序；tools/call：缺 name / CTA / 门禁拒绝 / 正常执行', async () => {
    const fixture = new ServerFixture();
    const listed = await fixture.call(McpProtocol.METHOD_TOOLS_LIST);
    const names = (listed['result'] as { tools: { name: string }[] }).tools.map((tool) => tool.name);
    assert.deepEqual(names, ['a-first', 'z-last']);
    const missing = await fixture.call(McpProtocol.METHOD_TOOLS_CALL, { arguments: {} });
    assert.equal(fixture.errorCodeOf(missing), McpProtocol.ERROR_INVALID_PARAMS);
    const unknownTool = await fixture.call(McpProtocol.METHOD_TOOLS_CALL, { name: 'missing', arguments: {} });
    assert.equal(fixture.errorCodeOf(unknownTool), McpProtocol.ERROR_METHOD_NOT_FOUND);
    const allowed = await fixture.call(McpProtocol.METHOD_TOOLS_CALL, { name: 'a-first', arguments: { x: 1 } });
    assert.equal((allowed['result'] as { content: { text: string }[] }).content[0]?.text, 'out:a-first');

    const ctaSeen: unknown[] = [];
    const ctaDeny = new ServerFixture({
      cta: {
        verify: (input) => {
          ctaSeen.push(input.attestation);
          return { ok: false, code: 'MISSING' };
        },
      },
    });
    const denied = await ctaDeny.call(McpProtocol.METHOD_TOOLS_CALL, { name: 'a-first', arguments: {} });
    assert.equal(ctaDeny.errorCodeOf(denied), McpProtocol.ERROR_INVALID_PARAMS);
    assert.deepEqual(ctaSeen, [undefined]);
    const ctaAllow = new ServerFixture({ cta: { verify: () => ({ ok: true }) } });
    const allowedByCta = await ctaAllow.call(McpProtocol.METHOD_TOOLS_CALL, { name: 'a-first', arguments: {} });
    assert.equal((allowedByCta['result'] as { isError: boolean }).isError, false);

    const gate: ToolGatePort = {
      gate: async () => ({ callId: 'x', ok: false, output: 'denied-output', error: 'denied-reason' }),
    };
    const gated = new ServerFixture({ gate });
    const gateDenied = await gated.call(McpProtocol.METHOD_TOOLS_CALL, { name: 'a-first', arguments: {} });
    const gateResult = gateDenied['result'] as { isError: boolean; content: { text: string }[] };
    assert.equal(gateResult.isError, true);
    assert.equal(gateResult.content[0]?.text, 'denied-reason');
    const gateAllow: ToolGatePort = { gate: async () => undefined };
    const gatePassed = new ServerFixture({ gate: gateAllow });
    const executed = await gatePassed.call(McpProtocol.METHOD_TOOLS_CALL, { name: 'a-first', arguments: {} });
    assert.equal((executed['result'] as { isError: boolean }).isError, false);
    const outputError = new ServerFixture({
      tools: {
        name: 'error-tools',
        list: () => [{ name: 'a-first', description: 'a', parameters: { type: 'object', properties: {} } }],
        execute: async (call) => ({ callId: call.id, ok: false, error: '执行失败' }),
      },
    });
    const failed = await outputError.call(McpProtocol.METHOD_TOOLS_CALL, { name: 'a-first', arguments: {} });
    const failedResult = failed['result'] as { isError: boolean; content: { text: string }[] };
    assert.equal(failedResult.isError, true);
    assert.equal(failedResult.content[0]?.text, '执行失败');
  });

  test('方法分发合并宿主与请求取消信号，缺省请求信号时使用宿主上下文', async () => {
    const base = new AbortController();
    const request = new AbortController();
    const seen: (AbortSignal | undefined)[] = [];
    const fixture = new ServerFixture({
      context: { ...context, signal: base.signal },
      tools: {
        name: 'capture',
        list: () => [{ name: 'echo', description: 'echo', parameters: { type: 'object', properties: {} } }],
        execute: async (call, current) => {
          seen.push(current.signal);
          return { callId: call.id, ok: true, output: 'ok' };
        },
      },
    });
    const { methods } = fixture;
    const ctx = { modern: true, clientCapabilities: {} };
    await methods.dispatch(McpProtocol.METHOD_TOOLS_CALL, { name: 'echo' }, ctx);
    await methods.dispatch(McpProtocol.METHOD_TOOLS_CALL, { name: 'echo' }, { ...ctx, signal: request.signal });
    assert.equal(seen[0], base.signal);
    request.abort();
    assert.equal(seen[1]?.aborted, true);
    assert.equal(base.signal.aborted, false);
  });

  test('未配置模板的资源后端返回空列表，CTA 缺少原因码时仍拒绝调用', async () => {
    const fixture = new ServerFixture({
      resources: { name: 'empty', list: async () => [], read: async (uri) => ({ uri, text: '' }) },
      cta: { verify: () => ({ ok: false }) },
    });
    const templates = await fixture.call(McpProtocol.METHOD_RESOURCES_TEMPLATES_LIST);
    assert.deepEqual((templates['result'] as { resourceTemplates: unknown[] }).resourceTemplates, []);
    const rejected = await fixture.call(McpProtocol.METHOD_TOOLS_CALL, { name: 'a-first' });
    assert.match((rejected['error'] as { message: string }).message, /UNKNOWN/u);
  });

  test('resources/*：list / templates / read 形状与错误码', async () => {
    const resources: ResourcePort = {
      name: 'res',
      list: async () => [{ uri: 'file:///a', name: 'a' }],
      read: async (uri) => ({ uri, text: 'body' }),
      templates: async () => [{ uriTemplate: 'file:///{name}', name: 't' }],
    };
    const fixture = new ServerFixture({ resources });
    const listed = await fixture.call(McpProtocol.METHOD_RESOURCES_LIST);
    assert.equal((listed['result'] as { resources: unknown[] }).resources.length, 1);
    assert.equal(Object.hasOwn(listed['result'] as object, 'nextCursor'), false);
    const templates = await fixture.call(McpProtocol.METHOD_RESOURCES_TEMPLATES_LIST);
    assert.equal((templates['result'] as { resourceTemplates: unknown[] }).resourceTemplates.length, 1);
    const read = await fixture.call(McpProtocol.METHOD_RESOURCES_READ, { uri: 'file:///a' });
    assert.deepEqual((read['result'] as { contents: unknown[] }).contents, [{ uri: 'file:///a', text: 'body' }]);
    const missingUri = await fixture.call(McpProtocol.METHOD_RESOURCES_READ, {});
    assert.equal(fixture.errorCodeOf(missingUri), McpProtocol.ERROR_INVALID_PARAMS);
    const noBackend = new ServerFixture();
    const noList = await noBackend.call(McpProtocol.METHOD_RESOURCES_LIST);
    assert.equal(noBackend.errorCodeOf(noList), McpProtocol.ERROR_METHOD_NOT_FOUND);
    const noTemplates = await noBackend.call(McpProtocol.METHOD_RESOURCES_TEMPLATES_LIST);
    assert.equal(noBackend.errorCodeOf(noTemplates), McpProtocol.ERROR_METHOD_NOT_FOUND);
    const noRead = await noBackend.call(McpProtocol.METHOD_RESOURCES_READ, { uri: 'file:///a' });
    assert.equal(noBackend.errorCodeOf(noRead), McpProtocol.ERROR_METHOD_NOT_FOUND);
    const withoutTemplates = new ServerFixture({
      resources: { name: 'res', list: async () => [], read: async (uri) => ({ uri, text: '', mimeType: 'text/plain' }) },
    });
    const mime = await withoutTemplates.call(McpProtocol.METHOD_RESOURCES_READ, { uri: 'file:///b' });
    assert.equal(
      ((mime['result'] as { contents: { mimeType?: string }[] }).contents[0]?.mimeType),
      'text/plain',
    );
  });

  test('prompts/*：list / get 形状与错误码', async () => {
    const prompts: PromptPort = {
      name: 'prompts',
      list: async () => [{ name: 'p', description: 'd' }],
      get: async (name, args) => `${name}:${String(args['q'])}`,
    };
    const fixture = new ServerFixture({ prompts });
    const listed = await fixture.call(McpProtocol.METHOD_PROMPTS_LIST);
    assert.equal((listed['result'] as { prompts: unknown[] }).prompts.length, 1);
    const got = await fixture.call(McpProtocol.METHOD_PROMPTS_GET, { name: 'p', arguments: { q: 1 } });
    assert.deepEqual((got['result'] as { messages: unknown[] }).messages, [
      { role: 'user', content: { type: 'text', text: 'p:1' } },
    ]);
    const missingName = await fixture.call(McpProtocol.METHOD_PROMPTS_GET, {});
    assert.equal(fixture.errorCodeOf(missingName), McpProtocol.ERROR_INVALID_PARAMS);
    const noBackend = new ServerFixture();
    assert.equal(noBackend.errorCodeOf(await noBackend.call(McpProtocol.METHOD_PROMPTS_LIST)), McpProtocol.ERROR_METHOD_NOT_FOUND);
    assert.equal(noBackend.errorCodeOf(await noBackend.call(McpProtocol.METHOD_PROMPTS_GET, { name: 'p' })), McpProtocol.ERROR_METHOD_NOT_FOUND);
  });

  test('skills/*：list / get 与未注入时的 -32601 / 未知技能', async () => {
    const skills: SkillRegistryPort = {
      list: () => [{ name: 's1', description: 'd1', instructions: 'do', tags: ['t'] }],
      get: (name: string) => (name === 's1' ? { name: 's1', description: 'd1', instructions: 'do' } : undefined),
    } as unknown as SkillRegistryPort;
    const fixture = new ServerFixture({ skills });
    const listed = await fixture.call(McpProtocol.METHOD_SKILLS_LIST);
    assert.equal((listed['result'] as { skills: { name: string }[] }).skills[0]?.name, 's1');
    const got = await fixture.call(McpProtocol.METHOD_SKILLS_GET, { name: 's1' });
    assert.equal((got['result'] as { instructions: string }).instructions, 'do');
    assert.equal(fixture.errorCodeOf(await fixture.call(McpProtocol.METHOD_SKILLS_GET, {})), McpProtocol.ERROR_INVALID_PARAMS);
    assert.equal(fixture.errorCodeOf(await fixture.call(McpProtocol.METHOD_SKILLS_GET, { name: 'nope' })), McpProtocol.ERROR_INVALID_PARAMS);
    const bare = new ServerFixture();
    assert.equal(bare.errorCodeOf(await bare.call(McpProtocol.METHOD_SKILLS_LIST)), McpProtocol.ERROR_METHOD_NOT_FOUND);
  });
});

const taskRecord: McpTaskRecord = {
  taskId: 'task-1',
  status: 'working',
  statusMessage: 'running',
  ttlMs: 1_000,
  pollIntervalMs: 50,
  result: { partial: true },
  error: { code: -1, message: 'warn' },
  inputRequests: { 'q1': { method: 'elicitation/create', params: {} } },
};

describe('McpMethodService：异步任务与 MRTR', () => {
  test('tasks/*：create / get / update / cancel 与参数校验', async () => {
    const seen: string[] = [];
    const tasks: McpTaskPort = {
      accepts: (name) => name === 'async-tool',
      create: async (request) => {
        seen.push(`create:${request.toolName}`);
        return taskRecord;
      },
      get: async (id) => (id === 'task-1' ? taskRecord : undefined),
      update: async (id) => (id === 'task-1' ? taskRecord : undefined),
      cancel: async (id) => (id === 'task-1' ? taskRecord : undefined),
    };
    const asyncTools: ToolPort = {
      name: 'async-tools',
      list: () => [{ name: 'async-tool', description: 'async', parameters: { type: 'object', properties: {} } }],
      execute: async (call) => ({ callId: call.id, ok: true, output: 'async' }),
    };
    const fixture = new ServerFixture({ tasks, tools: asyncTools });
    const { methods } = fixture;
    await assert.rejects(methods.dispatch(McpProtocol.METHOD_TASKS_GET, { taskId: 'x' },
      { modern: true, clientCapabilities: {} }), /Tasks 扩展能力/u);
    const created = await fixture.call(McpProtocol.METHOD_TOOLS_CALL, { name: 'async-tool', arguments: {} });
    const createdResult = created['result'] as { resultType: string; taskId: string; statusMessage: string };
    assert.equal(createdResult.resultType, 'task');
    assert.equal(createdResult.taskId, 'task-1');
    assert.equal(createdResult.statusMessage, 'running');
    assert.deepEqual(seen, ['create:async-tool']);
    const got = await fixture.call(McpProtocol.METHOD_TASKS_GET, { taskId: 'task-1' });
    assert.equal((got['result'] as { taskId: string }).taskId, 'task-1');
    assert.equal(fixture.errorCodeOf(await fixture.call(McpProtocol.METHOD_TASKS_GET, {})), McpProtocol.ERROR_INVALID_PARAMS);
    assert.equal(fixture.errorCodeOf(await fixture.call(McpProtocol.METHOD_TASKS_GET, { taskId: 'missing' })), McpProtocol.ERROR_INVALID_PARAMS);
    const updated = await fixture.call(McpProtocol.METHOD_TASKS_UPDATE, { taskId: 'task-1', inputResponses: {} });
    assert.equal((updated['result'] as { resultType: string }).resultType, 'complete');
    assert.equal(fixture.errorCodeOf(await fixture.call(McpProtocol.METHOD_TASKS_UPDATE, { taskId: 'missing' })), McpProtocol.ERROR_INVALID_PARAMS);
    const cancelled = await fixture.call(McpProtocol.METHOD_TASKS_CANCEL, { taskId: 'task-1' });
    assert.equal((cancelled['result'] as { resultType: string }).resultType, 'complete');
    assert.equal(fixture.errorCodeOf(await fixture.call(McpProtocol.METHOD_TASKS_CANCEL, {})), McpProtocol.ERROR_INVALID_PARAMS);
    assert.equal(
      fixture.errorCodeOf(await fixture.call(McpProtocol.METHOD_TASKS_CANCEL, { taskId: 'missing' })),
      McpProtocol.ERROR_INVALID_PARAMS,
    );

    const denied = new ServerFixture({
      tasks,
      tools: asyncTools,
      gate: { gate: async () => ({ callId: 'x', ok: false, output: 'gated', error: 'gated-error' }) },
    });
    const deniedTask = await denied.call(McpProtocol.METHOD_TOOLS_CALL, { name: 'async-tool', arguments: {} });
    assert.equal((deniedTask['result'] as { isError: boolean }).isError, true);
  });

  test('MRTR：legacy deny / respond；现代 input_required 缺能力 -32021', async () => {
    let mode: McpInputRequiredDecision = { kind: 'deny', message: '需人工拒绝' };
    const input: McpInputRequiredPort = {
      name: 'mrtr',
      evaluate: async () => mode,
    };
    const fixture = new ServerFixture({ inputRequired: input });
    const deniedLegacy = await fixture.call(McpProtocol.METHOD_TOOLS_CALL, { name: 'a-first', arguments: {} });
    assert.equal((deniedLegacy['result'] as { isError: boolean }).isError, true);
    mode = { kind: 'respond', output: 'answered' };
    const responded = await fixture.call(McpProtocol.METHOD_TOOLS_CALL, { name: 'a-first', arguments: {} });
    assert.equal((responded['result'] as { content: { text: string }[] }).content[0]?.text, 'answered');
    mode = { kind: 'respond', output: 'failed', isError: true };
    const failedRespond = await fixture.call(McpProtocol.METHOD_TOOLS_CALL, { name: 'a-first', arguments: {} });
    assert.equal((failedRespond['result'] as { isError: boolean }).isError, true);

    mode = {
      kind: 'input_required',
      inputRequests: { approval: { method: 'elicitation/create', params: {} } },
      state: { tool: 'a-first' },
      reason: '需要确认',
    };
    const legacyInput = await fixture.call(McpProtocol.METHOD_TOOLS_CALL, { name: 'a-first', arguments: {} }, false);
    assert.equal(fixture.errorCodeOf(legacyInput), McpProtocol.ERROR_INVALID_PARAMS);
    const modernNoCapability = await fixture.call(McpProtocol.METHOD_TOOLS_CALL, { name: 'a-first', arguments: {} }, true);
    assert.equal(fixture.errorCodeOf(modernNoCapability), McpProtocol.ERROR_MISSING_CLIENT_CAPABILITY);
  });

  test('MRTR：现代 input_required → requestState 重试 → allow 执行', async () => {
    const calls: unknown[] = [];
    let mode: McpInputRequiredDecision = {
      kind: 'input_required',
      inputRequests: { approval: { method: 'elicitation/create', params: {} } },
      state: { tool: 'a-first' },
    };
    const input: McpInputRequiredPort = {
      name: 'mrtr',
      evaluate: async (evaluation) => {
        calls.push({ attempt: evaluation.attempt, responses: evaluation.inputResponses, state: evaluation.state });
        return mode;
      },
    };
    const fixture = new ServerFixture({ inputRequired: input, requestStateSecret: 'test-secret' });
    const modernParams = (params: Record<string, unknown>): Record<string, unknown> => ({
      ...params,
      _meta: {
        [McpProtocol.META_PROTOCOL_VERSION]: McpProtocol.PROTOCOL_VERSION_V2,
        [McpProtocol.META_CLIENT_CAPABILITIES]: { elicitation: {} },
      },
    });
    const first = await fixture.server.handle({
      jsonrpc: '2.0',
      id: 1,
      method: McpProtocol.METHOD_TOOLS_CALL,
      params: modernParams({ name: 'a-first', arguments: {} }),
    } as RpcMessage);
    void first;
    const intermediate = fixture.transport.last() as { result: { resultType: string; requestState: string } };
    assert.equal(intermediate.result.resultType, 'input_required');
    assert.equal(typeof intermediate.result.requestState, 'string');
    mode = { kind: 'allow' };
    const retried = await fixture.server.handle({
      jsonrpc: '2.0',
      id: 2,
      method: McpProtocol.METHOD_TOOLS_CALL,
      params: modernParams({
        name: 'a-first',
        arguments: {},
        requestState: intermediate.result.requestState,
        inputResponses: { approval: { action: 'accept', content: { decision: 'allow' } } },
      }),
    } as RpcMessage);
    void retried;
    const executed = fixture.transport.last() as { result: { content: { text: string }[] } };
    assert.equal(executed.result.content[0]?.text, 'out:a-first');
    assert.equal((calls.at(-1) as { attempt: number }).attempt, 1);
    assert.deepEqual((calls.at(-1) as { state: unknown }).state, { tool: 'a-first' });

    const nonStringState = await fixture.call(McpProtocol.METHOD_TOOLS_CALL, { name: 'a-first', requestState: 5 }, true);
    assert.equal(fixture.errorCodeOf(nonStringState), McpProtocol.ERROR_INVALID_PARAMS);
    const badState = await fixture.call(McpProtocol.METHOD_TOOLS_CALL, { name: 'a-first', requestState: 'bogus' }, true);
    assert.equal(fixture.errorCodeOf(badState), McpProtocol.ERROR_INVALID_PARAMS);
    const responsesWithoutState = await fixture.call(McpProtocol.METHOD_TOOLS_CALL, { name: 'a-first', inputResponses: {} }, true);
    assert.equal(fixture.errorCodeOf(responsesWithoutState), McpProtocol.ERROR_INVALID_PARAMS);
    const replay = await fixture.server.handle({
      jsonrpc: '2.0',
      id: 3,
      method: McpProtocol.METHOD_TOOLS_CALL,
      params: modernParams({
        name: 'a-first',
        arguments: {},
        requestState: intermediate.result.requestState,
        inputResponses: [],
      }),
    } as RpcMessage);
    void replay;
    const badResponses = fixture.transport.last() as { error?: { code: number } };
    assert.equal(badResponses.error?.code, McpProtocol.ERROR_INVALID_PARAMS);
  });
});

describe('McpServer 薄壳：通知发布、公开清单与错误收敛', () => {
  test('notify* 与 listTools 委托；_meta 非法回 -32602；非 McpError 收敛 -32603', async () => {
    class ThrowingTools {
      public readonly name = 'throwing';
      public list(): readonly {
        readonly name: string;
        readonly description: string;
        readonly parameters: { readonly type: 'object'; readonly properties: Record<string, unknown> };
      }[] {
        return [{ name: 'throwing', description: 'throws', parameters: { type: 'object', properties: {} } }];
      }
      public async execute(): Promise<never> {
        throw new Error('工具炸了');
      }
    }
    const transport = new CaptureTransport();
    const server = new McpServer({
      host: testHost,
      transport,
      tools: new ThrowingTools(),
      context,
    });
    assert.equal((server.listTools() as { tools: unknown[] }).tools.length, 1);
    assert.equal(server.notifyToolsChanged(), 0);
    assert.equal(server.notifyPromptsChanged(), 0);
    assert.equal(server.notifyResourcesChanged(), 0);
    assert.equal(server.notifyResourceUpdated('file:///x'), 0);
    server.close();
    await server.handle({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: { _meta: [] },
    } as RpcMessage);
    const parseError = transport.last() as { error?: { code: number } };
    assert.equal(parseError.error?.code, McpProtocol.ERROR_INVALID_PARAMS);
    await server.handle({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'throwing', arguments: {}, _meta: modernMeta() },
    } as RpcMessage);
    const toolError = transport.last() as { error?: { code: number; message: string } };
    assert.equal(toolError.error?.code, McpProtocol.ERROR_INTERNAL);
    assert.match(String(toolError.error?.message), /工具炸了/u);
    await server.handle({
      jsonrpc: '2.0',
      method: 'notifications/cancelled',
      params: { requestId: 'missing' },
    } as RpcMessage);
    await server.handle({
      jsonrpc: '2.0',
      id: 3,
      result: {},
    } as RpcMessage);
  });
});

