/**
 * 覆盖率收口（attestkern-400a / protocols）：`McpGateway` 剩余分支。
 *
 * 连接器/客户端/注册表全部内存替身（不 spawn、不出网）：
 *  - 缺省连接器（`options.connector ?? mcpConnector`）；
 *  - 当前连接的 exit 回调（身份校验命中）+ 旧连接 close 抛错的两个 catch；
 *  - `isTransportFailure` 的「数字 code ⇒ 应用层错误」臂；
 *  - `renderStructured` 的 `JSON.stringify → undefined` 回落；
 *  - 非 Error 抛出（`String(error)`）。
 */
import assert from 'node:assert/strict';
import { describe, test } from 'vitest';

import type { McpConnectionHandle, McpConnectorPort } from '../../../../src/contracts/ports/mcp/mcpConnectorPort.ts';
import type { McpClientPort } from '../../../../src/contracts/ports/mcp/mcpClientPort.ts';
import type {
  McpCallToolResult,
  McpInitializeResult,
  McpToolDescriptor,
} from '../../../../src/contracts/ports/mcp/mcpProtocolTypes.ts';
import type { McpServerConfig } from '../../../../src/contracts/ports/mcp/mcpServerConfig.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../src/contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolHandler } from '../../../../src/contracts/ports/tool/toolHandler.ts';
import type { ToolRegistryPort } from '../../../../src/contracts/ports/tool/toolRegistryPort.ts';
import { McpGateway } from '../../../../src/protocols/mcp/mcpGateway.ts';
import { testHost } from '../../../fixtures/testHost.ts';

const context: ToolContext = { sessionId: 'attestkern-400a-gateway', workspaceRoot: '.' };

const info: McpInitializeResult = {
  protocolVersion: '2025-06-18',
  capabilities: { tools: {} },
  serverInfo: { name: 'fake', version: '1.0.0' },
};

const descriptorOf = (name: string): McpToolDescriptor => ({
  name,
  description: 'echo',
  inputSchema: { type: 'object', properties: {} },
});

/** 客户端替身：可切换工具清单、调用行为与关闭行为。 */
class FakeClient {
  public tools: McpToolDescriptor[] = [descriptorOf('echo')];
  public callResult: McpCallToolResult = {
    content: [{ type: 'text', text: 'hello' }],
    isError: false,
  };
  public callError: unknown;
  public closeThrows = false;
  public changes: (() => void) | undefined;

  public onToolsChanged(listener: () => void): void {
    this.changes = listener;
  }

  public async listTools(): Promise<readonly McpToolDescriptor[]> {
    return this.tools;
  }

  public async callTool(): Promise<McpCallToolResult> {
    if (this.callError !== undefined) throw this.callError;
    return this.callResult;
  }

  public close(): void {
    if (this.closeThrows) throw new Error('close failed');
  }
}

/** 连接器替身：记录每次连接的 exit 监听器（按连接隔离）。 */
class FakeConnector implements McpConnectorPort {
  public readonly clients: FakeClient[] = [];
  public readonly exitListeners: (() => void)[] = [];

  public async connect(_server: McpServerConfig): Promise<McpConnectionHandle> {
    const client = new FakeClient();
    this.clients.push(client);
    return {
      client: client as unknown as McpClientPort,
      info,
      close: () => {
        client.close();
      },
      onExit: (listener) => {
        this.exitListeners.push(listener);
      },
    };
  }
}

/** 注册表替身：记录注册/注销。 */
class FakeRegistry implements ToolRegistryPort {
  public readonly handlers = new Map<string, ToolHandler>();

  public register(definition: ToolDefinition, handler: ToolHandler): void {
    this.handlers.set(definition.name, handler);
  }

  public unregister(name: string): boolean {
    return this.handlers.delete(name);
  }
}

const serverOf = (name: string): McpServerConfig => ({ name, command: 'node' });

const call = { id: 'attestkern-400a-1', name: 'srv__echo', arguments: {} };

describe('McpGateway：连接回收与退出身份校验', () => {
  test('缺省 connector 也能构造（不注入时回落手写连接器）', () => {
    const gateway = new McpGateway({ host: testHost, registry: new FakeRegistry(), context, servers: [] });
    assert.deepEqual(gateway.bridgedTools(), []);
    gateway.close();
  });

  test('当前连接 exit：摘除登记并 close（close 抛错被吞）', async () => {
    const connector = new FakeConnector();
    const registry = new FakeRegistry();
    const gateway = new McpGateway({ host: testHost, registry, context, connector, servers: [serverOf('srv')] });
    await gateway.connectAll();
    const client = connector.clients[0];
    assert.ok(client !== undefined);
    client.closeThrows = true;
    connector.exitListeners[0]?.();
    assert.equal(connector.clients.length, 1);
    const result = await gateway
      .connectAll()
      .then((results) => results[0]);
    assert.equal(result?.error, undefined);
  });

  test('重建时旧连接 close 抛错不阻断重建（dispose 的 catch）', async () => {
    const connector = new FakeConnector();
    const registry = new FakeRegistry();
    const gateway = new McpGateway({ host: testHost, registry, context, connector, servers: [serverOf('srv')] });
    await gateway.connectAll();
    const first = connector.clients[0];
    assert.ok(first !== undefined);
    first.closeThrows = true;
    const rebuilt = await gateway.connectAll();
    assert.equal(connector.clients.length, 2);
    assert.equal(rebuilt[0]?.error, undefined);
    assert.deepEqual(gateway.bridgedTools(), ['srv__echo']);
  });
});

describe('McpGateway：错误分类与结构化输出回落', () => {
  test('数字 code 的调用错误：判为应用层错误，不重连', async () => {
    const connector = new FakeConnector();
    const registry = new FakeRegistry();
    const gateway = new McpGateway({ host: testHost, registry, context, connector, servers: [serverOf('srv')] });
    await gateway.connectAll();
    const client = connector.clients[0];
    assert.ok(client !== undefined);
    client.callError = Object.assign(new Error('app-level'), { code: 42 });
    const handler = registry.handlers.get('srv__echo');
    assert.ok(handler !== undefined);
    const result = await handler(call, context);
    assert.equal(result.ok, false);
    const second = await handler({ ...call, id: 'attestkern-400a-2' }, context);
    assert.equal(second.ok, false);
    assert.equal(connector.clients.length, 1, '应用层错误不得触发重连');
  });

  test('structuredContent 不可 JSON 序列化（函数）：回落 String(value)', async () => {
    const connector = new FakeConnector();
    const registry = new FakeRegistry();
    const gateway = new McpGateway({ host: testHost, registry, context, connector, servers: [serverOf('srv')] });
    await gateway.connectAll();
    const client = connector.clients[0];
    assert.ok(client !== undefined);
    const marker = 'attestkern-400a-render';
    client.callResult = {
      content: [{ type: 'text', text: 'text' }],
      isError: false,
      structuredContent: Object.assign(() => marker, { toString: () => marker }),
    };
    const handler = registry.handlers.get('srv__echo');
    assert.ok(handler !== undefined);
    const result = await handler(call, context);
    assert.equal(result.ok, true);
    assert.match(String(result.output), /attestkern-400a-render/u);
  });

  test('工具调用抛非 Error（字符串）：失败结果带原始文本', async () => {
    const connector = new FakeConnector();
    const registry = new FakeRegistry();
    const gateway = new McpGateway({ host: testHost, registry, context, connector, servers: [serverOf('srv')] });
    await gateway.connectAll();
    const client = connector.clients[0];
    assert.ok(client !== undefined);
    client.callError = 'attestkern-400a-string-error';
    const handler = registry.handlers.get('srv__echo');
    assert.ok(handler !== undefined);
    const result = await handler(call, context);
    assert.equal(result.ok, false);
    assert.match(String(result.error), /attestkern-400a-string-error/u);
  });
});
