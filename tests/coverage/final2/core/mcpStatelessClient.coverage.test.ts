/**
 * 覆盖率补测（final2 / protocols）：`McpStatelessClient` 的空响应/类型回退分支。
 *
 * 覆盖目标：
 *  - `listTools` / `listSkills` / `listResources` / `listPrompts`：响应缺字段时返回空数组；
 *  - `readResource`：`contents` 缺失与 `contents[0]` 字段非字符串的两种归一；
 *  - `getPrompt`：`messages` 缺失 / 首条无 content 时返回空串；
 *  - `callTool`：普通结果缺 content、task 结果缺字段、MRTR 有/无 `requestState` 的重试分支。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { RpcMessage } from '../../../../src/kernel/protocolsSupport.ts';
import type { McpInputHandler } from '../../../../src/contracts/ports/mcp/mcpInputHandler.ts';
import type { Transport } from '../../../../src/contracts/ports/server/transport.ts';
import { McpProtocol } from '../../../../src/protocols/mcp/mcpProtocol.ts';
import { McpStatelessClient } from '../../../../src/protocols/mcp/mcpStatelessClient.ts';

/** 内存 MCP 传输：记录出站、注入入站。 */
class FakeTransport implements Transport {
  public readonly sent: RpcMessage[] = [];
  private listener: ((message: RpcMessage) => void) | undefined;

  public send(message: RpcMessage): void {
    this.sent.push(message);
  }

  public onMessage(callback: (message: RpcMessage) => void): void {
    this.listener = callback;
  }

  public respond(id: number, result: unknown): void {
    this.listener?.({ jsonrpc: '2.0', id, result });
  }

  public lastId(): number | undefined {
    for (let index = this.sent.length - 1; index >= 0; index -= 1) {
      const message = this.sent[index];
      if (message !== undefined && 'method' in message && 'id' in message && typeof message.id === 'number') {
        return message.id;
      }
    }
    return undefined;
  }
}

/** 等待下一轮微任务，直到出现新的请求 id。 */
const nextId = async (transport: FakeTransport, previous: number | undefined): Promise<number> => {
  for (let index = 0; index < 100; index += 1) {
    const id = transport.lastId();
    if (id !== undefined && id !== previous) return id;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error('等待新请求超时');
};

/** 固定回答器。 */
class FixedInputHandler implements McpInputHandler {
  public async resolve(requests: readonly { readonly id: string }[]): Promise<readonly { readonly id: string; readonly value: unknown }[]> {
    return requests.map((request) => ({ id: request.id, value: 'yes' }));
  }
}

const clientOf = (transport: FakeTransport, withHandler = false): McpStatelessClient =>
  withHandler
    ? new McpStatelessClient({ transport, timeoutMs: 1_000, inputHandler: new FixedInputHandler() })
    : new McpStatelessClient({ transport, timeoutMs: 1_000 });

test('列表类方法：响应缺字段时返回空数组', async () => {
  const transport = new FakeTransport();
  const client = clientOf(transport);

  const tools = client.listTools();
  transport.respond(await nextId(transport, undefined), {});
  assert.deepEqual(await tools, []);

  const previous = transport.lastId();
  const skills = client.listSkills();
  transport.respond(await nextId(transport, previous), {});
  assert.deepEqual(await skills, []);

  const beforeResources = transport.lastId();
  const resources = client.listResources();
  transport.respond(await nextId(transport, beforeResources), {});
  assert.deepEqual(await resources, []);

  const beforePrompts = transport.lastId();
  const prompts = client.listPrompts();
  transport.respond(await nextId(transport, beforePrompts), {});
  assert.deepEqual(await prompts, []);
});

test('readResource：contents 缺失与字段类型不符的两级回退', async () => {
  const transport = new FakeTransport();
  const client = clientOf(transport);
  const first = client.readResource('file:///a.txt');
  transport.respond(await nextId(transport, undefined), {});
  assert.deepEqual(await first, { uri: 'file:///a.txt', text: '' });

  const previous = transport.lastId();
  const second = client.readResource('file:///b.txt');
  transport.respond(await nextId(transport, previous), {
    contents: [{ uri: 1, mimeType: 2, text: 3 }],
  });
  assert.deepEqual(await second, { uri: 'file:///b.txt', text: '' });
});

test('getPrompt：messages 缺失 / 首条无 content 时返回空串', async () => {
  const transport = new FakeTransport();
  const client = clientOf(transport);
  const empty = client.getPrompt('p');
  transport.respond(await nextId(transport, undefined), {});
  assert.equal(await empty, '');

  const previous = transport.lastId();
  const noContent = client.getPrompt('p');
  transport.respond(await nextId(transport, previous), { messages: [{}, { content: { text: 'x' } }] });
  assert.equal(await noContent, '');
});

test('callTool：普通结果缺 content 时返回空内容', async () => {
  const transport = new FakeTransport();
  const client = clientOf(transport);
  const pending = client.callTool('t', {});
  transport.respond(await nextId(transport, undefined), {});
  assert.deepEqual(await pending, { content: [], isError: false });
});

test('callTool：task 结果的字段守卫（缺 status / 合法）', async () => {
  const transport = new FakeTransport();
  const client = clientOf(transport);

  const missingStatus = client.callTool('t', {});
  transport.respond(await nextId(transport, undefined), { resultType: 'task', taskId: 't1' });
  assert.deepEqual(await missingStatus, { content: [], isError: false });

  const beforeValid = transport.lastId();
  const valid = client.callTool('t', {});
  transport.respond(await nextId(transport, beforeValid), {
    resultType: 'task',
    taskId: 't1',
    status: 'working',
  });
  const result = await valid;
  assert.equal((result.task as { taskId?: string }).taskId, 't1');
});

test('callTool：MRTR 仅带 requestState（无 inputHandler）时重试且不带 inputResponses', async () => {
  const transport = new FakeTransport();
  const client = clientOf(transport);
  const pending = client.callTool('t', {});
  const firstId = await nextId(transport, undefined);
  transport.respond(firstId, { resultType: 'input_required', requestState: 'state-1' });
  const retryId = await nextId(transport, firstId);
  const retry = transport.sent.find((message) => 'id' in message && message.id === retryId);
  const params = (retry as { params?: Record<string, unknown> }).params ?? {};
  assert.equal(params['requestState'], 'state-1');
  assert.equal('inputResponses' in params, false);
  transport.respond(retryId, { content: [] });
  assert.deepEqual(await pending, { content: [], isError: false });
});

test('callTool：MRTR 带 inputRequests 时由回答器产生 inputResponses（无 requestState）', async () => {
  const transport = new FakeTransport();
  const client = clientOf(transport, true);
  const pending = client.callTool('t', {});
  const firstId = await nextId(transport, undefined);
  transport.respond(firstId, { resultType: 'input_required', inputRequests: [{ id: 'q1', prompt: '确认？' }] });
  const retryId = await nextId(transport, firstId);
  const retry = transport.sent.find((message) => 'id' in message && message.id === retryId);
  const params = (retry as { params?: Record<string, unknown> }).params ?? {};
  assert.equal('inputResponses' in params, true);
  assert.equal('requestState' in params, false);
  transport.respond(retryId, { content: [{ type: 'text', text: 'ok' }] });
  const result = await pending;
  assert.equal(result.isError, false);
});

test('initialize：discover 结果被解析为协议信息', async () => {
  const transport = new FakeTransport();
  const client = clientOf(transport);
  const pending = client.initialize();
  transport.respond(await nextId(transport, undefined), {
    protocolVersion: McpProtocol.PROTOCOL_VERSION_V2,
    serverInfo: { name: 'srv', version: '1.0.0' },
    capabilities: {},
  });
  const info = await pending;
  assert.equal(info.serverInfo.name, 'srv');
});
