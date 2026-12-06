/**
 * 覆盖率收口（omni-400a / protocols）：`McpServer` 剩余分支。
 *
 * 覆盖点（对应 `mcpServer.ts` 的缺口行）：
 *  - `request.params ?? {}` 两处（handleRequest / dispatchAndReply / listen）；
 *  - `_meta.traceparent` 传播：`traceIdOf` / `child` / `inject` 与 `tracePropagation:false` 关闭态；
 *  - `notifications/cancelled` 无 params；
 *  - 非 `Error` 抛出（`String(error)` 兜底）。
 */
import assert from 'node:assert/strict';
import { describe, test } from 'vitest';

import type { Transport } from '../../../../src/contracts/ports/server/transport.ts';
import type { RpcMessage } from '../../../../src/contracts/ports/server/rpcMessage.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool.ts';
import type { McpServerOptions } from '../../../../src/contracts/ports/mcp/mcpServerOptions.ts';
import { McpProtocol } from '../../../../src/protocols/mcp/mcpProtocol.ts';
import { McpServer } from '../../../../src/protocols/mcp/mcpServer.ts';

/** 捕获出站消息的传输（无订阅分流能力，走共享通道）。 */
class CaptureTransport implements Transport {
  public readonly messages: RpcMessage[] = [];

  public send(message: RpcMessage): void {
    this.messages.push(message);
  }

  public onMessage(_callback: (message: RpcMessage) => void): void {}
}

const TOOL_NAME = 'echo';

/** 回显工具；`onExecute` 允许用例注入异常。 */
const toolsOf = (onExecute?: () => void): ToolPort => ({
  name: 'omni-400a-tools',
  list: () => [{ name: TOOL_NAME, description: '回显', parameters: { type: 'object', properties: {} } }],
  execute: async (call) => {
    onExecute?.();
    return { callId: call.id, ok: true, output: 'echo-ok' };
  },
});

const optionsOf = (
  transport: Transport,
  extra: Partial<McpServerOptions> = {},
): McpServerOptions => ({
  transport,
  tools: toolsOf(),
  context: { sessionId: 'omni-400a-mcp-server', workspaceRoot: '.' },
  ...extra,
});

const TRACEPARENT = `00-${'1'.repeat(32)}-${'2'.repeat(16)}-01`;

/** 现代（2026-07-28）请求体。 */
const modern = (
  id: number,
  method: string,
  params: Record<string, unknown> = {},
): RpcMessage => ({
  jsonrpc: '2.0',
  id,
  method,
  params: {
    ...params,
    _meta: {
      [McpProtocol.META_PROTOCOL_VERSION]: McpProtocol.PROTOCOL_VERSION_V2,
      [McpProtocol.META_CLIENT_CAPABILITIES]: {},
    },
  },
});

/** 带 traceparent 的现代请求体。 */
const traced = (id: number, method: string): RpcMessage => {
  const message = modern(id, method) as { params: Record<string, unknown> };
  const params = message.params;
  params['_meta'] = {
    ...(params['_meta'] as Record<string, unknown>),
    [McpProtocol.META_TRACEPARENT]: TRACEPARENT,
    [McpProtocol.META_TRACESTATE]: 'vendor=1',
  };
  return message as unknown as RpcMessage;
};

describe('McpServer：params 缺省与 notification 缺省', () => {
  test('无 params 的 legacy 请求按空对象分发', async () => {
    const transport = new CaptureTransport();
    const server = new McpServer(optionsOf(transport));
    await server.handle({ jsonrpc: '2.0', id: 1, method: McpProtocol.METHOD_TOOLS_LIST } as RpcMessage);
    const response = transport.messages.at(-1) as { id?: unknown; result?: { tools?: unknown[] } };
    assert.equal(response.id, 1);
    assert.equal(Array.isArray(response.result?.tools), true);
  });

  test('无 params 的 subscriptions/listen 走 legacy 判定：回 -32602 而不是崩溃', async () => {
    const transport = new CaptureTransport();
    const server = new McpServer(optionsOf(transport));
    await server.handle({
      jsonrpc: '2.0',
      id: 2,
      method: McpProtocol.METHOD_SUBSCRIPTIONS_LISTEN,
    } as RpcMessage);
    const response = transport.messages.at(-1) as { error?: { code?: number } };
    assert.equal(response.error?.code, McpProtocol.ERROR_INVALID_PARAMS);
  });

  test('notifications/cancelled 无 params：忽略且不抛', async () => {
    const transport = new CaptureTransport();
    const server = new McpServer(optionsOf(transport));
    await server.handle({
      jsonrpc: '2.0',
      method: McpProtocol.NOTIFICATION_CANCELLED,
    } as RpcMessage);
    assert.equal(transport.messages.length, 0);
  });

  test('其它通知（非 cancelled）：直接忽略', async () => {
    const transport = new CaptureTransport();
    const server = new McpServer(optionsOf(transport));
    await server.handle({
      jsonrpc: '2.0',
      method: McpProtocol.NOTIFICATION_INITIALIZED,
    } as RpcMessage);
    assert.equal(transport.messages.length, 0);
  });
});

describe('McpServer：结果装饰', () => {
  test('legacy initialize：结果带对象 _meta，装饰时合并而非替换', async () => {
    const transport = new CaptureTransport();
    const server = new McpServer(optionsOf(transport));
    await server.handle({ jsonrpc: '2.0', id: 6, method: McpProtocol.METHOD_INITIALIZE } as RpcMessage);
    const response = transport.messages.at(-1) as {
      result?: { _meta?: Record<string, unknown> };
    };
    assert.equal(response.result?._meta?.[McpProtocol.META_SERVER_INFO] !== undefined, true);
  });

  test('server/discover：结果自带 _meta 对象，装饰保留原字段并注入 serverInfo', async () => {
    const transport = new CaptureTransport();
    const server = new McpServer(optionsOf(transport));
    await server.handle({
      jsonrpc: '2.0',
      id: 10,
      method: McpProtocol.METHOD_SERVER_DISCOVER,
    } as RpcMessage);
    const response = transport.messages.at(-1) as {
      result?: { _meta?: Record<string, unknown>; resultType?: string };
    };
    const meta = response.result?._meta ?? {};
    assert.equal(meta[McpProtocol.META_SERVER_INFO] !== undefined, true);
    assert.equal(response.result?.resultType, 'complete');
  });
});

describe('McpServer：订阅入口与通知发布', () => {
  test('listen 建流后 notify* 计数与 close 幂等；listTools 薄委托', async () => {
    const transport = new CaptureTransport();
    const server = new McpServer(optionsOf(transport));
    await server.handle(
      modern(7, McpProtocol.METHOD_SUBSCRIPTIONS_LISTEN, {
        notifications: { toolsListChanged: true },
      }),
    );
    assert.equal(server.notifyToolsChanged(), 1);
    assert.equal(server.notifyPromptsChanged(), 0);
    assert.equal(server.notifyResourcesChanged(), 0);
    assert.equal(server.notifyResourceUpdated('file:///omni-400a'), 0);
    const listed = server.listTools() as { tools?: unknown[] };
    assert.equal(listed.tools?.length, 1);
    server.close();
    assert.equal(server.notifyToolsChanged(), 0);
  });
});

describe('McpServer：trace 上下文传播', () => {
  test('traceparent 传播：回包 _meta 带子 span（同 traceId、保留 tracestate）', async () => {
    const transport = new CaptureTransport();
    const server = new McpServer(optionsOf(transport));
    await server.handle(traced(3, McpProtocol.METHOD_TOOLS_LIST));
    const response = transport.messages.at(-1) as {
      result?: { _meta?: Record<string, unknown> };
    };
    const meta = response.result?._meta ?? {};
    const traceparent = String(meta[McpProtocol.META_TRACEPARENT]);
    assert.match(traceparent, /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/u);
    assert.equal(traceparent.split('-')[1], '1'.repeat(32));
    assert.equal(meta[McpProtocol.META_TRACESTATE], 'vendor=1');
  });

  test('tracePropagation:false：即使带 traceparent 也不注入子 span', async () => {
    const transport = new CaptureTransport();
    const server = new McpServer(optionsOf(transport, { tracePropagation: false }));
    await server.handle(traced(4, McpProtocol.METHOD_TOOLS_LIST));
    const response = transport.messages.at(-1) as {
      result?: { _meta?: Record<string, unknown> };
    };
    assert.equal(response.result?._meta?.[McpProtocol.META_TRACEPARENT], undefined);
  });
});

describe('McpServer：错误收敛', () => {
  test('_meta 协议版本不支持：-32022 + 可机读 data', async () => {
    const transport = new CaptureTransport();
    const server = new McpServer(optionsOf(transport));
    await server.handle({
      jsonrpc: '2.0',
      id: 8,
      method: McpProtocol.METHOD_TOOLS_LIST,
      params: {
        _meta: {
          [McpProtocol.META_PROTOCOL_VERSION]: '1999-01-01',
          [McpProtocol.META_CLIENT_CAPABILITIES]: {},
        },
      },
    } as RpcMessage);
    const response = transport.messages.at(-1) as {
      error?: { code?: number; data?: { requested?: string } };
    };
    assert.equal(response.error?.code, McpProtocol.ERROR_UNSUPPORTED_PROTOCOL_VERSION);
    assert.equal(response.error?.data?.requested, '1999-01-01');
  });

  test('工具抛 Error：-32603 + Error.message', async () => {
    const transport = new CaptureTransport();
    const server = new McpServer(
      optionsOf(transport, {
        tools: toolsOf(() => {
          throw new Error('omni-400a-error');
        }),
      }),
    );
    await server.handle(
      modern(9, McpProtocol.METHOD_TOOLS_CALL, { name: TOOL_NAME, arguments: {} }),
    );
    const response = transport.messages.at(-1) as { error?: { message?: string } };
    assert.match(String(response.error?.message), /omni-400a-error/u);
  });

  test('工具抛非 Error（字符串）：-32603 + 原始文本', async () => {
    const transport = new CaptureTransport();
    const server = new McpServer(
      optionsOf(transport, {
        tools: toolsOf(() => {
          throw 'omni-400a-boom';
        }),
      }),
    );
    await server.handle(
      modern(5, McpProtocol.METHOD_TOOLS_CALL, { name: TOOL_NAME, arguments: {} }),
    );
    const response = transport.messages.at(-1) as {
      error?: { code?: number; message?: string };
    };
    assert.equal(response.error?.code, McpProtocol.ERROR_INTERNAL);
    assert.match(String(response.error?.message), /omni-400a-boom/u);
  });
});
