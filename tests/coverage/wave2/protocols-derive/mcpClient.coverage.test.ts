/**
 * 覆盖率补测（wave2 / protocols-derive）：手写 `McpClient`（全方法 + 反向请求 + 失败路径）。
 *
 * 传输用内存替身（记录出站、可注入入站），不 spawn、不出网。
 */
import assert from 'node:assert/strict';
import { describe, test } from 'vitest';

import type { RpcMessage, RpcRequest } from '../../../../src/kernel/protocolsSupport.ts';
import type { TaintAttestation } from '../../../../src/contracts/ports/security/contextTaint.ts';
import type { Transport } from '../../../../src/contracts/ports/server/transport.ts';
import { McpClient } from '../../../../src/protocols/mcp/mcpClient.ts';
import { McpProtocol } from '../../../../src/protocols/mcp/mcpProtocol.ts';

const tick = async (): Promise<void> => new Promise<void>((resolve) => setTimeout(resolve, 2));

/** 内存传输替身。 */
class CaptureTransport implements Transport {
  public readonly sent: RpcMessage[] = [];
  public throwOnSend = false;
  private deliverTo: ((message: RpcMessage) => void) | undefined;

  public send(message: RpcMessage): void {
    if (this.throwOnSend) throw new Error('send failed');
    this.sent.push(message);
  }

  public onMessage(callback: (message: RpcMessage) => void): void {
    this.deliverTo = callback;
  }

  public deliver(message: RpcMessage): void {
    this.deliverTo?.(message);
  }

  public respond(id: string | number, result: unknown): void {
    this.deliver({ jsonrpc: '2.0', id, result } as RpcMessage);
  }

  public respondError(id: string | number, code: number, message: string): void {
    this.deliver({ jsonrpc: '2.0', id, error: { code, message } } as RpcMessage);
  }

  public requestOf(method: string): RpcRequest | undefined {
    return this.sent.find(
      (message): message is RpcRequest => 'method' in message && 'id' in message && message.method === method,
    );
  }

  public lastRequestOf(method: string): RpcRequest | undefined {
    return [...this.sent]
      .reverse()
      .find((message): message is RpcRequest => 'method' in message && 'id' in message && message.method === method);
  }

  public last(): RpcMessage | undefined {
    return this.sent.at(-1);
  }
}

const attestation: TaintAttestation = {
  ctaVersion: '1.0',
  invocationId: 'inv-1',
  parentTraceRef: 'trace-1',
  systemPromptDigest: 'digest-sys',
  dataPlaneMerkleRoot: 'merkle-root',
  taintLatticeLevel: 'TRUSTED_ONLY',
  toolEffectClass: 'READ_ONLY',
  iat: 1,
  exp: 2,
};

describe('McpClient 请求面', () => {
  test('initialize：能力按注入处理器声明并补发 notifications/initialized', async () => {
    const transport = new CaptureTransport();
    const client = new McpClient({
      transport,
      clientInfo: { name: 'cov-client', version: '9.9.9' },
      serverRequests: { sampling: async () => ({}), roots: async () => ({ roots: [] }) },
    });
    const initialized = client.initialize();
    const request = transport.requestOf(McpProtocol.METHOD_INITIALIZE);
    assert.ok(request !== undefined);
    const params = request.params as {
      capabilities: Record<string, unknown>;
      clientInfo: { name: string; version: string };
    };
    assert.deepEqual(params.capabilities, { sampling: {}, roots: { listChanged: false } });
    assert.deepEqual(params.clientInfo, { name: 'cov-client', version: '9.9.9' });
    transport.respond(request.id, { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 's', version: '1' } });
    assert.equal((await initialized).serverInfo.name, 's');
    const notification = transport.sent.find((message) => 'method' in message && message.method === McpProtocol.NOTIFICATION_INITIALIZED);
    assert.ok(notification !== undefined);
  });

  test('initialize：缺省 clientInfo 与未注入处理器时能力为空对象', async () => {
    const transport = new CaptureTransport();
    const client = new McpClient({ transport });
    const initialized = client.initialize();
    const request = transport.requestOf(McpProtocol.METHOD_INITIALIZE);
    assert.ok(request !== undefined);
    const params = request.params as { capabilities: Record<string, unknown>; clientInfo: { name: string } };
    assert.deepEqual(params.capabilities, {});
    assert.equal(params.clientInfo.name, 'omniharness-kernel');
    transport.respond(request.id, { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 's', version: '1' } });
    await initialized;
  });

  test('工具/资源/提示方法：形状归一与 ctxIsolation 透传', async () => {
    const transport = new CaptureTransport();
    const client = new McpClient({ transport });
    const listed = client.listTools();
    const listRequest = transport.requestOf(McpProtocol.METHOD_TOOLS_LIST);
    assert.ok(listRequest !== undefined);
    assert.deepEqual(listRequest.params, {});
    transport.respond(listRequest.id, { tools: [{ name: 'a' }] });
    assert.deepEqual((await listed).map((tool) => tool.name), ['a']);
    const emptyTools = client.listTools();
    const emptyRequest = transport.lastRequestOf(McpProtocol.METHOD_TOOLS_LIST);
    assert.ok(emptyRequest !== undefined);
    transport.respond(emptyRequest.id, {});
    assert.deepEqual(await emptyTools, []);

    const called = client.callTool('a', { x: 1 }, attestation);
    const callRequest = transport.requestOf(McpProtocol.METHOD_TOOLS_CALL);
    assert.ok(callRequest !== undefined);
    const callParams = callRequest.params as { arguments: unknown; _meta: Record<string, unknown> };
    assert.deepEqual(callParams.arguments, { x: 1 });
    assert.deepEqual(callParams._meta[McpProtocol.META_CTX_ISOLATION], attestation);
    transport.respond(callRequest.id, {
      content: [
        { type: 'text', text: 'ok' },
        { type: 'image', data: 'AA==', mimeType: 'image/png' },
        { type: 'resource', resource: { uri: 'file:///x', text: 't' } },
      ],
      isError: true,
      structuredContent: { n: 1 },
    });
    const result = await called;
    assert.equal(result.isError, true);
    assert.equal(result.content.length, 3);
    assert.deepEqual(result.structuredContent, { n: 1 });

    const resources = client.listResources();
    const resourceRequest = transport.requestOf(McpProtocol.METHOD_RESOURCES_LIST);
    assert.ok(resourceRequest !== undefined);
    transport.respond(resourceRequest.id, { resources: [{ uri: 'file:///r', name: 'r' }] });
    assert.equal((await resources)[0]?.uri, 'file:///r');

    const readContents = client.readResource('file:///fallback');
    const readRequest = transport.requestOf(McpProtocol.METHOD_RESOURCES_READ);
    assert.ok(readRequest !== undefined);
    transport.respond(readRequest.id, { contents: [{ text: 'body', mimeType: 'text/plain' }] });
    assert.deepEqual(await readContents, { uri: 'file:///fallback', mimeType: 'text/plain', text: 'body' });
    const readLegacy = client.readResource('file:///legacy');
    const legacyRequest = transport.lastRequestOf(McpProtocol.METHOD_RESOURCES_READ);
    assert.ok(legacyRequest !== undefined);
    transport.respond(legacyRequest.id, { uri: 'file:///legacy', mimeType: 'text/markdown' });
    assert.deepEqual(await readLegacy, { uri: 'file:///legacy', mimeType: 'text/markdown', text: '' });
    const readMissing = client.readResource('file:///missing');
    const missingRequest = transport.lastRequestOf(McpProtocol.METHOD_RESOURCES_READ);
    assert.ok(missingRequest !== undefined);
    transport.respond(missingRequest.id, {});
    assert.deepEqual(await readMissing, { uri: 'file:///missing', text: '' });

    const prompts = client.listPrompts();
    const promptListRequest = transport.requestOf(McpProtocol.METHOD_PROMPTS_LIST);
    assert.ok(promptListRequest !== undefined);
    transport.respond(promptListRequest.id, { prompts: [{ name: 'p' }] });
    assert.equal((await prompts)[0]?.name, 'p');
    const emptyPrompts = client.listPrompts();
    const emptyPromptRequest = transport.lastRequestOf(McpProtocol.METHOD_PROMPTS_LIST);
    assert.ok(emptyPromptRequest !== undefined);
    transport.respond(emptyPromptRequest.id, {});
    assert.deepEqual(await emptyPrompts, []);

    const prompt = client.getPrompt('p', { a: 1 });
    const promptRequest = transport.requestOf(McpProtocol.METHOD_PROMPTS_GET);
    assert.ok(promptRequest !== undefined);
    transport.respond(promptRequest.id, { messages: [{ content: { text: '正文' } }] });
    assert.equal(await prompt, '正文');
    const missingPrompt = client.getPrompt('p');
    const lastPromptRequest = transport.lastRequestOf(McpProtocol.METHOD_PROMPTS_GET);
    assert.ok(lastPromptRequest !== undefined);
    transport.respond(lastPromptRequest.id, {});
    assert.equal(await missingPrompt, '');
  });

  test('ping / JSON-RPC 错误 / 超时', async () => {
    const transport = new CaptureTransport();
    const client = new McpClient({ transport, timeoutMs: 100 });
    const ping = client.ping();
    const pingRequest = transport.requestOf(McpProtocol.METHOD_PING);
    assert.ok(pingRequest !== undefined);
    transport.respond(pingRequest.id, {});
    assert.equal(await ping, true);
    const failedPing = client.ping();
    const failedRequest = transport.requestOf(McpProtocol.METHOD_PING);
    assert.ok(failedRequest !== undefined);
    transport.respondError(failedRequest.id, -32601, 'nope');
    assert.equal(await failedPing, false);
    const errorCall = client.listTools();
    const errorRequest = transport.requestOf(McpProtocol.METHOD_TOOLS_LIST);
    assert.ok(errorRequest !== undefined);
    transport.respondError(errorRequest.id, -32603, 'boom');
    await assert.rejects(() => errorCall, (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal((error as Error & { code?: number }).code, McpProtocol.CODE_JSONRPC_ERROR);
      return true;
    });
    const short = new McpClient({ transport, timeoutMs: 5 });
    await assert.rejects(() => short.listTools(), /超时/u);
  });

  test('close：在途请求立即失败、新请求一律拒绝', async () => {
    const transport = new CaptureTransport();
    const client = new McpClient({ transport, timeoutMs: 5_000 });
    const pending = client.listTools();
    client.close('测试关闭');
    await assert.rejects(() => pending, /测试关闭/u);
    await assert.rejects(() => client.listTools(), /已关闭/u);
  });
});

describe('McpClient 反向请求与通知', () => {
  test('sampling / roots / fallback 处理器按方法应答', async () => {
    const transport = new CaptureTransport();
    const client = new McpClient({
      transport,
      serverRequests: {
        sampling: async (params) => ({ echoed: params }),
        roots: async () => ({ roots: [{ uri: 'file:///w' }] }),
        fallback: async (method) => ({ method }),
      },
    });
    transport.deliver({ jsonrpc: '2.0', id: 70, method: McpProtocol.METHOD_SAMPLING_CREATE_MESSAGE, params: { n: 1 } } as RpcMessage);
    await tick();
    const samplingResponse = transport.sent.at(-1) as { id: number; result?: unknown };
    assert.equal(samplingResponse.id, 70);
    assert.deepEqual(samplingResponse.result, { echoed: { n: 1 } });
    transport.deliver({ jsonrpc: '2.0', id: 71, method: McpProtocol.METHOD_ROOTS_LIST, params: {} } as RpcMessage);
    await tick();
    assert.deepEqual((transport.sent.at(-1) as { result: unknown }).result, { roots: [{ uri: 'file:///w' }] });
    transport.deliver({ jsonrpc: '2.0', id: 72, method: 'custom/method', params: {} } as RpcMessage);
    await tick();
    assert.deepEqual((transport.sent.at(-1) as { result: unknown }).result, { method: 'custom/method' });
    client.close();
  });

  test('未注入处理器回 -32601；处理器抛错回 -32603', async () => {
    const transport = new CaptureTransport();
    new McpClient({ transport });
    transport.deliver({ jsonrpc: '2.0', id: 80, method: 'sampling/createMessage', params: {} } as RpcMessage);
    await tick();
    const missing = transport.sent.at(-1) as { error?: { code: number } };
    assert.equal(missing.error?.code, McpProtocol.ERROR_METHOD_NOT_FOUND);
    const failing = new McpClient({ transport, serverRequests: { sampling: async () => { throw new Error('采样失败'); } } });
    transport.deliver({ jsonrpc: '2.0', id: 81, method: 'sampling/createMessage', params: {} } as RpcMessage);
    await tick();
    const failed = transport.sent.at(-1) as { error?: { code: number; message: string } };
    assert.equal(failed.error?.code, McpProtocol.ERROR_INTERNAL);
    assert.match(String(failed.error?.message), /采样失败/u);
    failing.close();
  });

  test('发送失败只告警（事件回调不打崩进程）', async () => {
    const transport = new CaptureTransport();
    new McpClient({ transport });
    transport.throwOnSend = true;
    transport.deliver({ jsonrpc: '2.0', id: 90, method: 'sampling/createMessage', params: {} } as RpcMessage);
    await tick();
    assert.equal(transport.sent.length, 0);
  });

  test('工具列表变化通知触发回调；无关通知与未知响应 id 忽略', async () => {
    const transport = new CaptureTransport();
    const client = new McpClient({ transport });
    let changes = 0;
    client.onToolsChanged(() => {
      changes += 1;
    });
    transport.deliver({ jsonrpc: '2.0', method: McpProtocol.NOTIFICATION_TOOLS_LIST_CHANGED } as RpcMessage);
    assert.equal(changes, 1);
    transport.deliver({ jsonrpc: '2.0', method: 'notifications/other' } as RpcMessage);
    transport.deliver({ jsonrpc: '2.0', id: 'not-a-number', result: {} } as RpcMessage);
    transport.deliver({ jsonrpc: '2.0', id: 999, result: {} } as RpcMessage);
    await tick();
    assert.equal(changes, 1);
    client.close();
  });
});
