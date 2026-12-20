/**
 * MCP Tasks 扩展：tools/call 返回 task，tasks/get / tasks/update / tasks/cancel 与能力声明。
 */
import { testHost } from '../fixtures/testHost.ts';
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { McpServer } from '../../src/protocols/mcp/mcpServer.ts';
import { McpMethodService } from '../../src/protocols/mcp/mcpMethodService.ts';
import { McpProtocol } from '../../src/protocols/mcp/mcpProtocol.ts';
import type { Transport } from '../../src/contracts/ports/server/transport.ts';
import type { RpcMessage } from '../../src/contracts/ports/server/rpcMessage.ts';
import type { ToolPort } from '../../src/contracts/ports/tool/tool/toolPort.ts';
import type {
  McpTaskPort,
  McpTaskRecord,
} from '../../src/contracts/ports/mcp/mcpTaskPort.ts';

class CaptureTransport implements Transport {
  public readonly messages: RpcMessage[] = [];
  public send(message: RpcMessage): void {
    this.messages.push(message);
  }
  public onMessage(_callback: (message: RpcMessage) => void): void {}
}

const tools = (executed: { count: number }): ToolPort => ({
  name: 'task-tools',
  list: () => [{ name: 'slow', description: '慢任务', parameters: { type: 'object', properties: {} } }],
  execute: async (call) => {
    executed.count += 1;
    return { callId: call.id, ok: true, output: 'sync' };
  },
});

const taskPort = (): McpTaskPort => {
  let current: McpTaskRecord = {
    taskId: 't1',
    status: 'working',
    ttlMs: 60_000,
    pollIntervalMs: 1_000,
  };
  return {
    accepts: (name) => name === 'slow',
    create: async () => current,
    get: async () => current,
    update: async (_taskId, inputResponses) => {
      current = {
        ...current,
        status: 'completed',
        result: { inputResponses },
      };
      return current;
    },
    cancel: async () => {
      current = { ...current, status: 'cancelled' };
      return current;
    },
  };
};

const request = (id: number, method: string, params: Record<string, unknown> = {}): RpcMessage =>
  ({ jsonrpc: '2.0', id, method, params: { _meta: { [McpProtocol.META_PROTOCOL_VERSION]: McpProtocol.PROTOCOL_VERSION_V2, [McpProtocol.META_CLIENT_CAPABILITIES]: { extensions: { [McpProtocol.EXTENSION_TASKS]: {} } } }, ...params } }) as RpcMessage;

const lastResult = (transport: CaptureTransport): Record<string, unknown> => {
  const last = transport.messages.at(-1) as { result?: Record<string, unknown> } | undefined;
  assert.ok(last?.result !== undefined);
  return last.result;
};

test('MCP Tasks：异步工具返回 task；get/update/cancel 闭环；能力声明', async () => {
  const transport = new CaptureTransport();
  const executed = { count: 0 };
  const server = new McpServer({
    host: testHost,
    transport,
    tools: tools(executed),
    context: { sessionId: 'mcp-tasks', workspaceRoot: '.' },
    tasks: taskPort(),
  });

  await server.handle(
    request(1, McpProtocol.METHOD_TOOLS_CALL, { name: 'slow', arguments: {} }),
  );
  const created = lastResult(transport);
  assert.equal(created['resultType'], 'task');
  assert.equal(created['taskId'], 't1');
  assert.equal(created['status'], 'working');
  assert.equal(executed.count, 0, '异步任务不应同步执行工具');

  await server.handle(request(2, McpProtocol.METHOD_TASKS_GET, { taskId: 't1' }));
  assert.equal(lastResult(transport)['status'], 'working');

  await server.handle(
    request(3, McpProtocol.METHOD_TASKS_UPDATE, {
      taskId: 't1',
      inputResponses: { q1: 'yes' },
    }),
  );
  const updated = lastResult(transport);
  assert.equal(updated['resultType'], 'complete');
  // 2026-12-12 CR2 L3：update/cancel 必须回任务快照（旧实现只回 {resultType:'complete'}，
  // 客户端 task loop 的快照分支不可达）。
  assert.equal(updated['taskId'], 't1');
  assert.equal(updated['status'], 'completed');
  await server.handle(request(30, McpProtocol.METHOD_TASKS_GET, { taskId: 't1' }));
  assert.equal(lastResult(transport)['status'], 'completed');
  assert.deepEqual(lastResult(transport)['result'], { inputResponses: { q1: 'yes' } });

  await server.handle(request(4, McpProtocol.METHOD_TASKS_CANCEL, { taskId: 't1' }));
  assert.equal(lastResult(transport)['resultType'], 'complete');
  assert.equal(lastResult(transport)['status'], 'cancelled');
  await server.handle(request(40, McpProtocol.METHOD_TASKS_GET, { taskId: 't1' }));
  assert.equal(lastResult(transport)['status'], 'cancelled');

  await server.handle(request(5, McpProtocol.METHOD_SERVER_DISCOVER));
  const discover = lastResult(transport) as {
    capabilities?: { extensions?: Record<string, unknown> };
  };
  assert.ok(discover.capabilities?.extensions?.[McpProtocol.EXTENSION_TASKS] !== undefined);
});

test('MCP Tasks：未注入任务端口时 tools/call 同步执行且 tasks/get 不存在', async () => {
  const transport = new CaptureTransport();
  const executed = { count: 0 };
  const server = new McpServer({
    host: testHost,
    transport,
    tools: tools(executed),
    context: { sessionId: 'mcp-tasks', workspaceRoot: '.' },
  });
  await server.handle(
    request(1, McpProtocol.METHOD_TOOLS_CALL, { name: 'slow', arguments: {} }),
  );
  assert.equal(executed.count, 1);
  await server.handle(request(2, McpProtocol.METHOD_TASKS_GET, { taskId: 't1' }));
  const error = transport.messages.at(-1) as { error?: { code?: number } } | undefined;
  assert.equal(error?.error?.code, McpProtocol.ERROR_METHOD_NOT_FOUND);
});

test('MCP Tasks + CTA：异步任务创建透传 _meta.ctxIsolation', async () => {
  const transport = new CaptureTransport();
  const executed = { count: 0 };
  let captured: unknown;
  const tasks: McpTaskPort = {
    accepts: () => true,
    create: async (request) => {
      captured = request.ctxIsolation;
      return { taskId: 't1', status: 'working' };
    },
    get: async () => undefined,
    update: async () => undefined,
    cancel: async () => undefined,
  };
  const server = new McpServer({
    host: testHost,
    transport,
    tools: tools(executed),
    context: { sessionId: 'mcp-tasks', workspaceRoot: '.' },
    tasks,
    cta: { verify: () => ({ ok: true }) },
  });
  await server.handle(
    request(1, McpProtocol.METHOD_TOOLS_CALL, {
      name: 'slow',
      arguments: {},
      _meta: {
        'io.modelcontextprotocol/protocolVersion': '2026-07-28',
        'io.modelcontextprotocol/clientCapabilities': { extensions: { [McpProtocol.EXTENSION_TASKS]: {} } },
        [McpProtocol.META_CTX_ISOLATION]: { ctaVersion: '1.0' },
      },
    }),
  );
  assert.deepEqual(captured, { ctaVersion: '1.0' });
  assert.equal(executed.count, 0);
});

test('CR2 M1：tools/call 出站按 UTF-8 字节截断（不放大、不切代理对）', async () => {
  const transport = new CaptureTransport();
  const limit = McpMethodService.MAX_RESULT_BYTES;
  const huge = '😀'.repeat(Math.ceil(limit / 4) + 100);
  const server = new McpServer({
    host: testHost,
    transport,
    tools: {
      name: 'big-tools',
      list: () => [{ name: 'big', description: 'b', parameters: { type: 'object', properties: {} } }],
      execute: async (call) => ({ callId: call.id, ok: true, output: huge }),
    },
    context: { sessionId: 'mcp-big', workspaceRoot: '.' },
  });
  await server.handle(request(70, McpProtocol.METHOD_TOOLS_CALL, { name: 'big', arguments: {} }));
  const content = lastResult(transport)['content'] as readonly { readonly text?: string }[];
  const text = content[0]?.text ?? '';
  assert.ok(
    Buffer.byteLength(text, 'utf8') <= limit + 256,
    `截断后字节数必须回到上限量级（实际 ${String(Buffer.byteLength(text, 'utf8'))}）`,
  );
  assert.equal(text.includes('\uFFFD'), false, '不得留下孤立 surrogate/替换符');
  assert.match(text, /已截断/u);
});
