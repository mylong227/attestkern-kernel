/**
 * 覆盖率收口（attestkern-400a / protocols）：`McpServer` 剩余分支。
 *
 * 覆盖点（对应 `mcpServer.ts` 的缺口行）：
 *  - `request.params ?? {}` 两处（handleRequest / dispatchAndReply / listen）；
 *  - `_meta.traceparent` 传播：`traceIdOf` / `child` / `inject` 与 `tracePropagation:false` 关闭态；
 *  - `notifications/cancelled` 无 params；
 *  - 非 `Error` 抛出（`String(error)` 兜底）。
 */
import assert from 'node:assert/strict';
import { testHost } from '../../../fixtures/testHost.ts';
import { describe, test } from 'vitest';

import type { Transport } from '../../../../src/contracts/ports/server/transport.ts';
import type { RpcMessage } from '../../../../src/contracts/ports/server/rpcMessage.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';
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
  name: 'attestkern-400a-tools',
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
  host: testHost,
  transport,
  tools: toolsOf(),
  context: { sessionId: 'attestkern-400a-mcp-server', workspaceRoot: '.' },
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
  test('无 params 的旧请求明确拒绝', async () => {
    const transport = new CaptureTransport();
    const server = new McpServer(optionsOf(transport));
    await server.handle({ jsonrpc: '2.0', id: 1, method: McpProtocol.METHOD_TOOLS_LIST } as RpcMessage);
    const response = transport.messages.at(-1) as { id?: unknown; error?: { code: number } };
    assert.equal(response.id, 1);
    assert.equal(response.error?.code, McpProtocol.ERROR_INVALID_PARAMS);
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

describe('McpServer：notifications/cancelled 取消在途 tools/call（归属校验）', () => {
  /** 取消通知（`params._meta.clientInfo` 即归属）。 */
  const cancelOf = (requestId: number, client: string): RpcMessage => ({
    jsonrpc: '2.0',
    method: McpProtocol.NOTIFICATION_CANCELLED,
    params: {
      requestId,
      _meta: { [McpProtocol.META_CLIENT_INFO]: { name: client, version: '1.0' } },
    },
  } as RpcMessage);

  /** 给请求补 `_meta.clientInfo`（归属由发起方自述）。 */
  const withClient = (message: RpcMessage, client: string): RpcMessage => {
    const params = (message as { params?: Record<string, unknown> }).params ?? {};
    params['_meta'] = {
      ...(params['_meta'] as Record<string, unknown>),
      [McpProtocol.META_CLIENT_INFO]: { name: client, version: '1.0' },
    };
    return message;
  };

  test('归属一致的取消：工具收到 abort，且被取消的请求不回包', async () => {
    const transport = new CaptureTransport();
    const started: { signal: AbortSignal | undefined } = { signal: undefined };
    const server = new McpServer(
      optionsOf(transport, {
        tools: {
          name: 'attestkern-400a-pending-tools',
          list: () => [{ name: TOOL_NAME, description: '慢工具', parameters: { type: 'object', properties: {} } }],
          execute: async (call, context) => {
            started.signal = context.signal;
            const signal = context.signal;
            if (signal !== undefined && !signal.aborted) {
              await new Promise<void>((resolve) => {
                signal.addEventListener('abort', () => resolve(), { once: true });
              });
            }
            return { callId: call.id, ok: true, output: 'done' };
          },
        },
      }),
    );
    const pending = server.handle(
      withClient(modern(11, McpProtocol.METHOD_TOOLS_CALL, { name: TOOL_NAME, arguments: {} }), 'client-a'),
    );
    for (let tick = 0; tick < 50 && started.signal === undefined; tick += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    assert.ok(started.signal !== undefined, '工具必须已开始执行');
    await server.handle(cancelOf(11, 'client-a'));
    await pending;
    assert.equal(started.signal.aborted, true, '取消必须真正中止在途工具');
    assert.equal(
      transport.messages.some((message) => 'id' in message && message.id === 11),
      false,
      '被取消的请求不得回包',
    );
  });

  test('归属不符的取消被忽略：另一个客户端关不掉在途调用', async () => {
    const transport = new CaptureTransport();
    const started: { signal: AbortSignal | undefined } = { signal: undefined };
    const release: { resolve?: () => void } = {};
    const server = new McpServer(
      optionsOf(transport, {
        tools: {
          name: 'attestkern-400a-foreign-tools',
          list: () => [{ name: TOOL_NAME, description: '慢工具', parameters: { type: 'object', properties: {} } }],
          execute: async (call, context) => {
            started.signal = context.signal;
            await new Promise<void>((resolve) => {
              release.resolve = resolve;
            });
            return { callId: call.id, ok: true, output: 'done' };
          },
        },
      }),
    );
    const pending = server.handle(
      withClient(modern(12, McpProtocol.METHOD_TOOLS_CALL, { name: TOOL_NAME, arguments: {} }), 'client-a'),
    );
    for (let tick = 0; tick < 50 && started.signal === undefined; tick += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    await server.handle(cancelOf(12, 'client-b'));
    assert.equal(started.signal?.aborted, false, '非归属方的取消不得中止工具');
    release.resolve?.();
    await pending;
    assert.equal(
      transport.messages.some((message) => 'id' in message && message.id === 12),
      true,
      '未被取消的请求必须回包',
    );
  });

  test('订阅取消同样校验归属：别人关不掉订阅流', async () => {
    const transport = new CaptureTransport();
    const server = new McpServer(optionsOf(transport));
    await server.handle(
      withClient(
        modern(7, McpProtocol.METHOD_SUBSCRIPTIONS_LISTEN, { notifications: { toolsListChanged: true } }),
        'client-a',
      ),
    );
    assert.equal(server.notifyToolsChanged(), 1);
    await server.handle(cancelOf(7, 'client-b'));
    assert.equal(server.notifyToolsChanged(), 1, '归属不符的取消失效');
    await server.handle(cancelOf(7, 'client-a'));
    assert.equal(server.notifyToolsChanged(), 0, '归属一致的取消关闭订阅');
  });
});

describe('McpServer：结果装饰', () => {
  test('旧 initialize 缺少现代信封时明确拒绝', async () => {
    const transport = new CaptureTransport();
    const server = new McpServer(optionsOf(transport));
    await server.handle({ jsonrpc: '2.0', id: 6, method: McpProtocol.METHOD_INITIALIZE } as RpcMessage);
    const response = transport.messages.at(-1) as {
      error?: { code: number };
    };
    assert.equal(response.error?.code, McpProtocol.ERROR_INVALID_PARAMS);
  });

  test('server/discover：结果自带 _meta 对象，装饰保留原字段并注入 serverInfo', async () => {
    const transport = new CaptureTransport();
    const server = new McpServer(optionsOf(transport));
    await server.handle(modern(10, McpProtocol.METHOD_SERVER_DISCOVER));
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
    assert.equal(server.notifyResourceUpdated('file:///attestkern-400a'), 0);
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
          throw new Error('attestkern-400a-error');
        }),
      }),
    );
    await server.handle(
      modern(9, McpProtocol.METHOD_TOOLS_CALL, { name: TOOL_NAME, arguments: {} }),
    );
    const response = transport.messages.at(-1) as { error?: { message?: string } };
    assert.match(String(response.error?.message), /attestkern-400a-error/u);
  });

  test('工具抛非 Error（字符串）：-32603 + 原始文本', async () => {
    const transport = new CaptureTransport();
    const server = new McpServer(
      optionsOf(transport, {
        tools: toolsOf(() => {
          throw 'attestkern-400a-boom';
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
    assert.match(String(response.error?.message), /attestkern-400a-boom/u);
  });
});
