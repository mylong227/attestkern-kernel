/**
 * `SdkMcpClientAdapter` 覆盖率补测（wave2 / browser-mcp）。
 *
 * `@modelcontextprotocol/client` 被整模块替换为进程内假 Client（不建连接、不起子进程、不发网络）。
 * 所有远端返回形状都是 `unknown`，本文件据此验证适配器的收窄与机读错误标记。
 */
import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';

const fake = vi.hoisted(() => {
  class FakeClient {
    public static instances: FakeClient[] = [];
    public static nextServerVersion: unknown;
    public static nextCapabilities: unknown;
    public static nextProtocolVersion: unknown;
    public static nextListTools: unknown = { tools: [] };
    public static nextListToolsError: unknown;
    public static nextCallTool: unknown = { content: [], isError: false };
    public static nextCallToolError: unknown;
    public static nextResources: unknown = { resources: [] };
    public static nextResourcesError: unknown;
    public static nextReadResource: unknown = { contents: [] };
    public static nextReadResourceError: unknown;
    public static nextPrompts: unknown = { prompts: [] };
    public static nextPromptsError: unknown;
    public static nextPrompt: unknown = { messages: [] };
    public static nextPromptError: unknown;
    public static nextTask: unknown = { taskId: 'task-1', status: 'completed' };
    public static nextPingError: unknown;
    public static nextCloseReject = false;

    public static reset(): void {
      FakeClient.instances = [];
      FakeClient.nextServerVersion = undefined;
      FakeClient.nextCapabilities = undefined;
      FakeClient.nextProtocolVersion = undefined;
      FakeClient.nextListTools = { tools: [] };
      FakeClient.nextListToolsError = undefined;
      FakeClient.nextCallTool = { content: [], isError: false };
      FakeClient.nextCallToolError = undefined;
      FakeClient.nextResources = { resources: [] };
      FakeClient.nextResourcesError = undefined;
      FakeClient.nextReadResource = { contents: [] };
      FakeClient.nextReadResourceError = undefined;
      FakeClient.nextPrompts = { prompts: [] };
      FakeClient.nextPromptsError = undefined;
      FakeClient.nextPrompt = { messages: [] };
      FakeClient.nextPromptError = undefined;
      FakeClient.nextTask = { taskId: 'task-1', status: 'completed' };
      FakeClient.nextPingError = undefined;
      FakeClient.nextCloseReject = false;
    }

    public readonly clientInfo: unknown;
    public readonly clientOptions: unknown;
    public readonly transportArgs: unknown[] = [];
    public notificationMethod: string | undefined;
    public notificationHandler: (() => Promise<void>) | undefined;
    public readonly toolOptions: unknown[] = [];
    public readonly callArgs: unknown[] = [];
    public readonly resourceOptions: unknown[] = [];
    public readonly readArgs: unknown[] = [];
    public readonly promptOptions: unknown[] = [];
    public readonly promptArgs: unknown[] = [];
    public readonly requestArgs: unknown[] = [];
    public closeCalls = 0;

    public constructor(clientInfo: unknown, clientOptions: unknown) {
      this.clientInfo = clientInfo;
      this.clientOptions = clientOptions;
      FakeClient.instances.push(this);
    }

    public async connect(transport: unknown): Promise<void> {
      this.transportArgs.push(transport);
    }

    public getServerVersion(): unknown {
      return FakeClient.nextServerVersion;
    }

    public getServerCapabilities(): unknown {
      return FakeClient.nextCapabilities;
    }

    public getNegotiatedProtocolVersion(): unknown {
      return FakeClient.nextProtocolVersion;
    }

    public setNotificationHandler(
      method: string,
      handler: () => Promise<void>,
    ): void {
      this.notificationMethod = method;
      this.notificationHandler = handler;
    }

    public async listTools(_params: unknown, options: unknown): Promise<unknown> {
      this.toolOptions.push(options);
      if (FakeClient.nextListToolsError !== undefined) throw FakeClient.nextListToolsError;
      return FakeClient.nextListTools;
    }

    public async callTool(params: unknown, options: unknown): Promise<unknown> {
      this.callArgs.push({ params, options });
      if (FakeClient.nextCallToolError !== undefined) throw FakeClient.nextCallToolError;
      return FakeClient.nextCallTool;
    }

    public async listResources(_params: unknown, options: unknown): Promise<unknown> {
      this.resourceOptions.push(options);
      if (FakeClient.nextResourcesError !== undefined) throw FakeClient.nextResourcesError;
      return FakeClient.nextResources;
    }

    public async readResource(params: unknown, options: unknown): Promise<unknown> {
      this.readArgs.push({ params, options });
      if (FakeClient.nextReadResourceError !== undefined) {
        throw FakeClient.nextReadResourceError;
      }
      return FakeClient.nextReadResource;
    }

    public async listPrompts(_params: unknown, options: unknown): Promise<unknown> {
      this.promptOptions.push(options);
      if (FakeClient.nextPromptsError !== undefined) throw FakeClient.nextPromptsError;
      return FakeClient.nextPrompts;
    }

    public async getPrompt(params: unknown, options: unknown): Promise<unknown> {
      this.promptArgs.push({ params, options });
      if (FakeClient.nextPromptError !== undefined) throw FakeClient.nextPromptError;
      return FakeClient.nextPrompt;
    }

    public async ping(_options: unknown): Promise<unknown> {
      if (FakeClient.nextPingError !== undefined) throw FakeClient.nextPingError;
      return {};
    }

    public async request(request: unknown, _schema: unknown, options: unknown): Promise<unknown> {
      this.requestArgs.push({ request, options });
      return FakeClient.nextTask;
    }

    public async close(): Promise<void> {
      this.closeCalls += 1;
      if (FakeClient.nextCloseReject) throw new Error('close-boom');
    }
  }
  return { FakeClient };
});

vi.mock('@modelcontextprotocol/client', () => ({ Client: fake.FakeClient }));

import type { Transport } from '@modelcontextprotocol/client';
import { SdkMcpClientAdapter } from '../../../../src/protocols/mcpBridge/sdkMcpClientAdapter.ts';
import type { SdkMcpClientOptions } from '../../../../src/protocols/mcpBridge/sdkMcpClientAdapter/sdkMcpClientOptions.ts';
import type { TaintAttestation } from '../../../../src/contracts/ports/security/contextTaint/taintAttestation.ts';
import { McpProtocol } from '../../../../src/protocols/mcp/mcpProtocol.ts';

const transport = { close: async (): Promise<void> => undefined } as unknown as Transport;
const options = (extra: Partial<SdkMcpClientOptions> = {}): SdkMcpClientOptions => ({
  clientName: 'test-client',
  clientVersion: '9.9.9',
  ...extra,
});

const connectOf = async (
  extra: Partial<SdkMcpClientOptions> = {},
): Promise<SdkMcpClientAdapter> => await SdkMcpClientAdapter.connect(transport, options(extra));

const latest = (): InstanceType<typeof fake.FakeClient> =>
  fake.FakeClient.instances.at(-1) as InstanceType<typeof fake.FakeClient>;

const codeOf = (error: unknown): unknown => (error as { readonly code?: unknown }).code;

afterEach(() => {
  fake.FakeClient.reset();
});

test('connect / initialize：握手结果按 SDK 值收窄映射', async () => {
  fake.FakeClient.nextServerVersion = { name: 'remote', version: '1.2.3' };
  fake.FakeClient.nextCapabilities = { tools: {}, resources: {}, prompts: {} };
  fake.FakeClient.nextProtocolVersion = '2026-07-28';

  const adapter = await connectOf();
  const init = await adapter.initialize();
  assert.deepEqual(init, {
    protocolVersion: '2026-07-28',
    capabilities: { tools: {}, resources: {}, prompts: {} },
    serverInfo: { name: 'remote', version: '1.2.3' },
  });
  assert.deepEqual(latest().clientInfo, { name: 'test-client', version: '9.9.9' });
  const options = latest().clientOptions as { extensions: readonly { id: string; setup: unknown }[] };
  assert.equal(typeof options.extensions[0]?.setup, 'function');
  assert.deepEqual({ ...options, extensions: options.extensions.map((extension) => extension.id) }, {
    capabilities: { elicitation: { form: {} } },
    extensions: ['io.modelcontextprotocol/tasks'],
    versionNegotiation: { mode: { pin: '2026-07-28' } },
    inputRequired: { autoFulfill: false },
  });
  assert.equal(latest().transportArgs[0], transport);
  assert.equal(
    latest().notificationMethod,
    'notifications/tools/list_changed',
    '构造时必须注册工具列表变化通知',
  );
});

test('connect / initialize：SDK 缺省值收窄为空串 / 空能力', async () => {
  const adapter = await connectOf();
  const init = await adapter.initialize();
  assert.deepEqual(init, {
    protocolVersion: '',
    capabilities: {},
    serverInfo: { name: '', version: '' },
  });

  fake.FakeClient.nextServerVersion = { name: 42, version: null };
  fake.FakeClient.nextCapabilities = {};
  fake.FakeClient.nextProtocolVersion = undefined;
  const partial = await connectOf();
  assert.deepEqual((await partial.initialize()).serverInfo, { name: '', version: '' });
  assert.deepEqual((await partial.initialize()).capabilities, {});
});

test('listTools：工具描述归一（缺字段 / required 去重 / 非数组 required）', async () => {
  fake.FakeClient.nextListTools = {
    tools: [
      {
        name: 'alpha',
        description: '第一件',
        inputSchema: {
          type: 'object',
          properties: { a: { type: 'string' }, b: { type: 'number' } },
          required: ['a', 'a', 7, '', 'b'],
        },
      },
      { name: 'beta' },
      {
        name: 9,
        description: false,
        inputSchema: { properties: null, required: 'a' },
      },
      {
        inputSchema: { required: [] },
      },
      {},
    ],
  };
  const adapter = await connectOf({ timeoutMs: 4_000 });
  const tools = await adapter.listTools();
  assert.equal(tools.length, 5);

  assert.equal(tools[0]?.name, 'alpha');
  assert.equal(tools[0]?.description, '第一件');
  assert.deepEqual(tools[0]?.inputSchema.required, ['a', 'b']);
  assert.deepEqual(tools[0]?.inputSchema.properties, {
    a: { type: 'string' },
    b: { type: 'number' },
  });

  assert.deepEqual(tools[1]?.inputSchema, { type: 'object', properties: {} });
  assert.equal('required' in (tools[1]?.inputSchema ?? {}), false);

  assert.equal(tools[2]?.name, '');
  assert.equal(tools[2]?.description, '');
  assert.deepEqual(tools[2]?.inputSchema.properties, {});
  assert.equal('required' in (tools[2]?.inputSchema ?? {}), false);

  assert.deepEqual(tools[3]?.inputSchema.required, []);
  assert.deepEqual(tools[3]?.inputSchema.properties, {});

  assert.deepEqual(latest().toolOptions[0], { timeout: 4_000 });
});

test('listTools：tools 缺失返回空数组；未配置超时传 undefined', async () => {
  fake.FakeClient.nextListTools = {};
  const adapter = await connectOf();
  assert.deepEqual(await adapter.listTools(), []);
  assert.equal(latest().toolOptions[0], undefined);
});

test('callTool：内容块归一 / isError / structuredContent / CTA 信封', async () => {
  fake.FakeClient.nextCallTool = {
    content: [
      { type: 'text', text: 'hello' },
      { type: 'image', mimeType: 'image/png', data: 'AAAA' },
      { type: 'resource_link', uri: 'file:///x', name: 'x' },
    ],
    isError: true,
    structuredContent: { answer: 42 },
  };
  const adapter = await connectOf({ timeoutMs: 500 });
  const attestation = { ctaVersion: '1.0', invocationId: 'inv-1' } as unknown as TaintAttestation;
  const result = await adapter.callTool('echo', { message: 'hi' }, attestation);

  assert.equal(result.isError, true);
  assert.equal(result.content[0]?.text, 'hello');
  assert.match(result.content[1]?.text ?? '', /图片：image\/png/u);
  assert.match(result.content[2]?.text ?? '', /资源链接：x file:\/\/\/x/u);
  assert.deepEqual(result.structuredContent, { answer: 42 });

  const request = latest().callArgs[0] as {
    readonly params: {
      readonly name: string;
      readonly arguments: unknown;
      readonly _meta?: Record<string, unknown>;
    };
    readonly options: unknown;
  };
  assert.equal(request.params.name, 'echo');
  assert.deepEqual(request.params.arguments, { message: 'hi' });
  assert.equal(request.params._meta?.[McpProtocol.META_CTX_ISOLATION], attestation);
  assert.deepEqual(request.options, { timeout: 500, allowInputRequired: true });
});

test('callTool：缺少必填 content 的响应明确拒绝', async () => {
  fake.FakeClient.nextCallTool = {};
  const adapter = await connectOf();
  await assert.rejects(adapter.callTool('noop', {}), /最终工具结果非法/u);
  const request = latest().callArgs[0] as { readonly params: Record<string, unknown> };
  assert.equal('_meta' in request.params, false);
});

test('listResources / readResource：形状归一与首条内容收敛', async () => {
  fake.FakeClient.nextResources = {
    resources: [
      {
        uri: 'file:///a',
        name: 'a',
        description: '资源 A',
        mimeType: 'text/plain',
      },
      { uri: 1, name: null, description: 2 },
      {},
    ],
  };
  fake.FakeClient.nextReadResource = {
    contents: [{ uri: 'file:///a', mimeType: 'text/markdown', text: '# hi' }],
  };
  const adapter = await connectOf();
  const resources = await adapter.listResources();
  assert.deepEqual(resources[0], {
    uri: 'file:///a',
    name: 'a',
    description: '资源 A',
    mimeType: 'text/plain',
  });
  assert.deepEqual(resources[1], { uri: '', name: '' });
  assert.deepEqual(resources[2], { uri: '', name: '' });

  const content = await adapter.readResource('file:///fallback');
  assert.deepEqual(content, {
    uri: 'file:///a',
    mimeType: 'text/markdown',
    text: '# hi',
  });

  fake.FakeClient.nextReadResource = {
    contents: [{ type: 'text', text: 'plain' }],
  };
  assert.deepEqual(await adapter.readResource('file:///fallback'), {
    uri: 'file:///fallback',
    text: 'plain',
  });

  fake.FakeClient.nextReadResource = { contents: [] };
  assert.deepEqual(await adapter.readResource('file:///empty'), {
    uri: 'file:///empty',
    text: '',
  });

  fake.FakeClient.nextReadResource = { contents: [{}] };
  const unknownText = await adapter.readResource('file:///unknown');
  assert.equal(unknownText.uri, 'file:///unknown');
  assert.match(unknownText.text, /未建模内容块/u);
});

test('listResources / readResource：缺失数组返回空', async () => {
  fake.FakeClient.nextResources = {};
  fake.FakeClient.nextReadResource = {};
  const adapter = await connectOf();
  assert.deepEqual(await adapter.listResources(), []);
  assert.deepEqual(await adapter.readResource('file:///x'), { uri: 'file:///x', text: '' });
});

test('listPrompts / getPrompt：参数模板归一与非字符串实参丢弃', async () => {
  fake.FakeClient.nextPrompts = {
    prompts: [
      {
        name: 'summarize',
        description: '总结',
        arguments: [
          { name: 'text', description: '正文', required: true },
          { name: 'tone', required: false },
          {},
        ],
      },
      { name: 7, description: 8 },
      {},
    ],
  };
  fake.FakeClient.nextPrompt = {
    messages: [{ content: { type: 'text', text: 'rendered' } }],
  };
  const adapter = await connectOf();
  const prompts = await adapter.listPrompts();
  assert.deepEqual(prompts[0], {
    name: 'summarize',
    description: '总结',
    arguments: [
      { name: 'text', description: '正文', required: true },
      { name: 'tone', required: false },
      { name: '', required: false },
    ],
  });
  assert.deepEqual(prompts[1], { name: '', arguments: [] });
  assert.deepEqual(prompts[2], { name: '', arguments: [] });
  fake.FakeClient.nextPrompts = {};
  assert.deepEqual(await adapter.listPrompts(), []);

  const text = await adapter.getPrompt('summarize', {
    text: 'hi',
    count: 3,
    nested: { a: 1 },
    tone: 'short',
  });
  assert.equal(text, 'rendered');
  const request = latest().promptArgs[0] as {
    readonly params: { readonly name: string; readonly arguments: unknown };
  };
  assert.equal(request.params.name, 'summarize');
  assert.deepEqual(request.params.arguments, { text: 'hi', tone: 'short' });
});

test('getPrompt：空消息 / 非对象内容 / 字符串内容都收敛为空串', async () => {
  const adapter = await connectOf();
  assert.equal(await adapter.getPrompt('x'), '');

  fake.FakeClient.nextPrompt = { messages: [] };
  assert.equal(await adapter.getPrompt('x'), '');

  fake.FakeClient.nextPrompt = { messages: [{ content: null }] };
  assert.equal(await adapter.getPrompt('x'), '');

  fake.FakeClient.nextPrompt = { messages: [{ content: 'plain-string' }] };
  assert.equal(await adapter.getPrompt('x'), '');

  fake.FakeClient.nextPrompt = { messages: [{ content: { text: 'fallback' } }] };
  assert.equal(await adapter.getPrompt('x'), 'fallback');
});

test('ping：成功为 true，任何失败收敛为 false', async () => {
  const adapter = await connectOf();
  assert.equal(await adapter.ping(), true);
  fake.FakeClient.nextPingError = new Error('down');
  assert.equal(await adapter.ping(), false);
});

test('onToolsChanged：通知到达触发唯一监听（后注册覆盖先注册）', async () => {
  const adapter = await connectOf();
  const calls: string[] = [];
  adapter.onToolsChanged(() => {
    calls.push('first');
  });
  adapter.onToolsChanged(() => {
    calls.push('second');
  });
  await latest().notificationHandler?.();
  assert.deepEqual(calls, ['second']);
});

test('close：幂等、可自定义原因、关闭后拒绝新请求', async () => {
  const adapter = await connectOf();
  adapter.close('测试原因');
  adapter.close();
  assert.equal(latest().closeCalls, 1);
  await assert.rejects(adapter.listTools(), /MCP 客户端已关闭/u);
});

test('close：底层 close 拒绝时走 debug 分支且不抛出', async () => {
  fake.FakeClient.nextCloseReject = true;
  const adapter = await connectOf();
  adapter.close();
  await new Promise<void>((resolve) => {
    setImmediate(resolve);
  });
  assert.equal(latest().closeCalls, 1);
});

test('request：SDK 超时 / 未连接错误重打 MCP_TIMEOUT 机读标记', async () => {
  const adapter = await connectOf();
  for (const code of ['REQUEST_TIMEOUT', 'NOT_CONNECTED']) {
    const original = Object.assign(new Error(`sdk-${code}`), { code });
    fake.FakeClient.nextListToolsError = original;
    await assert.rejects(adapter.listTools(), (error: unknown) => {
      assert.equal(codeOf(error), McpProtocol.CODE_TIMEOUT);
      assert.match(String((error as Error).message), new RegExp(`sdk-${code}`, 'u'));
      return true;
    });
  }
});

test('request：连接关闭 / 其他错误保持原对象（不误标超时）', async () => {
  const adapter = await connectOf();
  const closed = Object.assign(new Error('connection-closed'), { code: 'CONNECTION_CLOSED' });
  fake.FakeClient.nextListToolsError = closed;
  await assert.rejects(adapter.listTools(), (error: unknown) => {
    assert.equal(error, closed);
    assert.equal(codeOf(error), 'CONNECTION_CLOSED');
    return true;
  });

  const other = new Error('boom');
  fake.FakeClient.nextResourcesError = other;
  await assert.rejects(adapter.listResources(), (error: unknown) => {
    assert.equal(error, other);
    return true;
  });

  fake.FakeClient.nextResourcesError = 'raw-string';
  await assert.rejects(adapter.listResources(), (error: unknown) => {
    assert.equal(error, 'raw-string');
    return true;
  });
});

test('tasks/get|update|cancel：AbortSignal 与超时按 SDK RequestOptions 透传', async () => {
  const adapter = await connectOf({ timeoutMs: 1_234 });
  const controller = new AbortController();
  assert.equal((await adapter.getTask('task-1', controller.signal))?.status, 'completed');
  assert.equal((await adapter.updateTask('task-1', { answer: 'yes' }, controller.signal))?.taskId, 'task-1');
  assert.equal((await adapter.cancelTask('task-1', controller.signal))?.status, 'completed');
  await adapter.getTask('task-1');
  const requests = latest().requestArgs as readonly {
    readonly request: { readonly method?: string };
    readonly options: unknown;
  }[];
  assert.deepEqual(requests.map((entry) => entry.request.method), [
    McpProtocol.METHOD_TASKS_GET,
    McpProtocol.METHOD_TASKS_UPDATE,
    McpProtocol.METHOD_TASKS_CANCEL,
    McpProtocol.METHOD_TASKS_GET,
  ]);
  for (const entry of requests.slice(0, 3)) {
    assert.deepEqual(entry.options, { timeout: 1_234, signal: controller.signal });
  }
  assert.deepEqual(requests[3]?.options, { timeout: 1_234 });

  const signalOnly = await connectOf();
  await signalOnly.getTask('task-1', controller.signal);
  assert.deepEqual((latest().requestArgs.at(-1) as { readonly options?: unknown }).options, {
    signal: controller.signal,
  });
});

test('outputSchema：畸形 schema 剥夺结构化校验，合法 schema 校验 structuredContent', async () => {
  fake.FakeClient.nextListTools = {
    tools: [
      { name: 'invalid-schema', outputSchema: { type: 'bogus' } },
      { name: 'valid-schema', outputSchema: { type: 'object', properties: { x: { type: 'number' } } } },
    ],
  };
  const adapter = await connectOf();
  assert.equal((await adapter.listTools()).length, 2);

  fake.FakeClient.nextCallTool = { content: [], isError: false, structuredContent: { x: 1 } };
  assert.equal((await adapter.callTool('valid-schema', {})).isError, false);
  fake.FakeClient.nextCallTool = { content: [], isError: false, structuredContent: { x: 'bad' } };
  await assert.rejects(adapter.callTool('valid-schema', {}), /结构化输出/u);
  fake.FakeClient.nextCallTool = { content: [], isError: true, structuredContent: { x: 'ignored' } };
  assert.equal((await adapter.callTool('valid-schema', {})).isError, true);

  fake.FakeClient.nextCallTool = { content: [], isError: false, structuredContent: { any: true } };
  assert.equal((await adapter.callTool('invalid-schema', {})).isError, false);
});
