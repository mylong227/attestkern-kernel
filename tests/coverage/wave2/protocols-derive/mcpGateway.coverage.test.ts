/**
 * 覆盖率补测（wave2 / protocols-derive）：`McpGateway` 多服务器桥接/重连/完整性/关闭。
 *
 * 连接器与客户端全部是内存替身（不 spawn、不出网）；注册表替身记录注册/注销。
 */
import assert from 'node:assert/strict';
import { describe, test } from 'vitest';

import type { McpConnectionHandle,McpConnectorPort } from '../../../../src/contracts/ports/mcp/mcpConnectorPort.ts';
import type { McpClientPort } from '../../../../src/contracts/ports/mcp/mcpClientPort.ts';
import type { McpCallToolResult,McpInitializeResult,McpToolDescriptor } from '../../../../src/contracts/ports/mcp/mcpProtocolTypes.ts';
import type { ToolDefinition } from '../../../../src/contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolHandler } from '../../../../src/contracts/ports/tool/toolHandler.ts';
import type { ToolRegistryPort } from '../../../../src/contracts/ports/tool/toolRegistryPort.ts';
import type { McpServerConfig } from '../../../../src/contracts/ports/mcp/mcpServerConfig.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';
import { McpGateway } from '../../../../src/protocols/mcp/mcpGateway.ts';
import { McpProtocol } from '../../../../src/protocols/mcp/mcpProtocol.ts';
import { testHost } from '../../../fixtures/testHost.ts';

const context: ToolContext = { sessionId: 'mcp-gateway', workspaceRoot: '.' };

const descriptorOf = (name: string, description = 'echo'): McpToolDescriptor => ({
  name,
  description,
  inputSchema: { type: 'object', properties: {} },
});

const info: McpInitializeResult = {
  protocolVersion: '2025-06-18',
  capabilities: { tools: {} },
  serverInfo: { name: 'fake', version: '1.0.0' },
};

/** 客户端替身：可切换工具清单与调用行为。 */
class FakeClient {
  public tools: McpToolDescriptor[] = [descriptorOf('echo'), descriptorOf('calc')];
  public callResult: McpCallToolResult = {
    content: [{ type: 'text', text: 'hello' }],
    isError: false,
    structuredContent: { a: 1 },
  };
  public callError: unknown;
  public listError: unknown;
  /** 测试缝：listTools 先发信号再等待，用于构造「close 落在 listTools 期间」的竞态。 */
  public listGate: Promise<void> | undefined;
  public onListStarted: (() => void) | undefined;
  public changes: (() => void) | undefined;
  public closes = 0;
  public closeThrows = false;

  public onToolsChanged(listener: () => void): void {
    this.changes = listener;
  }

  public async initialize(): Promise<McpInitializeResult> {
    return info;
  }

public async listTools(): Promise<readonly McpToolDescriptor[]> {
    this.onListStarted?.();
    if (this.listGate !== undefined) await this.listGate;
    if (this.listError !== undefined) throw this.listError;
    return this.tools;
  }

  public async callTool(): Promise<McpCallToolResult> {
    if (this.callError !== undefined) throw this.callError;
    return this.callResult;
  }

  public async listResources(): Promise<never[]> {
    return [];
  }

  public async readResource(uri: string): Promise<{ uri: string; text: string }> {
    return { uri, text: '' };
  }

  public async listPrompts(): Promise<never[]> {
    return [];
  }

  public async getPrompt(): Promise<string> {
    return '';
  }

  public async ping(): Promise<boolean> {
    return true;
  }

  public close(): void {
    this.closes += 1;
    if (this.closeThrows) throw new Error('close failed');
  }
}

/** 连接器替身：按 server 名返回同一个 client，可注入失败。 */
class FakeConnector implements McpConnectorPort {
  public readonly clients = new Map<string, FakeClient>();
  public readonly handles: McpConnectionHandle[] = [];
  public readonly exitListeners: (() => void)[] = [];
  public failFor: string | undefined;
  public connects = 0;

  public async connect(server: McpServerConfig): Promise<McpConnectionHandle> {
    this.connects += 1;
    if (this.failFor === server.name) throw new Error(`connect failed: ${server.name}`);
    const client = this.clients.get(server.name) ?? new FakeClient();
    this.clients.set(server.name, client);
    const handle: McpConnectionHandle = {
      client: client as unknown as McpClientPort,
      info,
      close: () => {
        client.close();
      },
      onExit: (listener) => {
        this.exitListeners.push(listener);
      },
    };
    this.handles.push(handle);
    return handle;
  }
}

/** 注册表替身：记录注册与注销。 */
class FakeRegistry implements ToolRegistryPort {
  public readonly handlers = new Map<string, ToolHandler>();
  public readonly definitions = new Map<string, ToolDefinition>();
  public readonly unregistered: string[] = [];

  public register(definition: ToolDefinition, handler: ToolHandler): void {
    if (this.handlers.has(definition.name)) throw new Error(`duplicate tool: ${definition.name}`);
    this.definitions.set(definition.name, definition);
    this.handlers.set(definition.name, handler);
  }

  public unregister(name: string): boolean {
    this.unregistered.push(name);
    this.definitions.delete(name);
    return this.handlers.delete(name);
  }
}

const serverOf = (name: string): McpServerConfig => ({ name, command: 'node' });

describe('McpGateway 桥接与调用', () => {
  test('connectAll：白名单拒绝 / 连接失败隔离 / 工具注册带前缀', async () => {
    const connector = new FakeConnector();
    connector.failFor = 'broken';
    const registry = new FakeRegistry();
    const gateway = new McpGateway({
      host: testHost,
      registry,
      context,
      connector,
      servers: [serverOf('ok'), serverOf('broken')],
    });
    const results = await gateway.connectAll();
    assert.deepEqual(results[0]?.tools, ['ok__echo', 'ok__calc']);
    assert.match(results[1]?.error ?? '', /connect failed/u);
    assert.deepEqual(gateway.bridgedTools(), ['ok__echo', 'ok__calc']);
    const denied = new McpGateway({
      host: testHost,
      registry: new FakeRegistry(),
      context,
      connector,
      servers: [serverOf('blocked')],
      allowedServers: ['allowed'],
    });
    const deniedResults = await denied.connectAll();
    assert.match(deniedResults[0]?.error ?? '', /白名单/u);
  });

  test('invoke：文本 + 结构化输出 + task；远端 isError 收敛为失败结果', async () => {
    const connector = new FakeConnector();
    const registry = new FakeRegistry();
    const gateway = new McpGateway({ host: testHost, registry, context, connector, servers: [serverOf('srv')] });
    await gateway.connectAll();
    const handler = registry.handlers.get('srv__echo');
    assert.ok(handler !== undefined);
    const call = { id: 'local-1', name: 'srv__echo', arguments: { q: 1 } };
    const okResult = await handler(call, context);
    assert.equal(okResult.ok, true);
    assert.match(String(okResult.output), /hello/u);
    assert.match(String(okResult.output), /结构化输出/u);

    const client = connector.clients.get('srv');
    assert.ok(client !== undefined);
    client.callResult = {
      content: [{ type: 'text', text: 'remote-failed' }],
      isError: true,
    };
    const failed = await handler(call, context);
    assert.equal(failed.ok, false);
    assert.match(String(failed.error), /remote-failed/u);

    client.callError = Object.assign(new Error('remote json-rpc'), { code: McpProtocol.CODE_JSONRPC_ERROR });
    const jsonRpcFailed = await handler(call, context);
    assert.equal(jsonRpcFailed.ok, false);
    assert.equal(connector.connects, 1, '应用层错误不得触发重连');
    client.callError = Object.assign(new Error('timeout'), { code: McpProtocol.CODE_TIMEOUT });
    const timedOut = await handler(call, context);
    assert.equal(timedOut.ok, false);
    assert.equal(connector.connects, 1, '单次超时不得触发重连');
  });

  test('传输失败：标记失效并在下次调用按需重连（旧连接被关闭）', async () => {
    const connector = new FakeConnector();
    const registry = new FakeRegistry();
    const gateway = new McpGateway({ host: testHost, registry, context, connector, servers: [serverOf('srv')] });
    await gateway.connectAll();
    const handler = registry.handlers.get('srv__echo');
    assert.ok(handler !== undefined);
    const client = connector.clients.get('srv');
    assert.ok(client !== undefined);
    client.callError = new Error('socket dead');
    const failed = await handler({ id: 'c1', name: 'srv__echo', arguments: {} }, context);
    assert.equal(failed.ok, false);
    assert.equal(client.closes, 1, '失效连接必须被关闭');
    client.callError = undefined;
    client.tools = [descriptorOf('echo2')];
    const reconnected = await handler({ id: 'c2', name: 'srv__echo', arguments: {} }, context);
    assert.equal(reconnected.ok, true);
    assert.equal(connector.connects, 2);
    assert.deepEqual(gateway.bridgedTools(), ['srv__echo2']);
  });

  test('onExit：旧连接迟到的退出不得摘掉新连接', async () => {
    const connector = new FakeConnector();
    const registry = new FakeRegistry();
    const gateway = new McpGateway({ host: testHost, registry, context, connector, servers: [serverOf('srv')] });
    await gateway.connectAll();
    const handler = registry.handlers.get('srv__echo');
    assert.ok(handler !== undefined);
    const oldClient = connector.clients.get('srv');
    assert.ok(oldClient !== undefined);
    oldClient.callError = new Error('dead');
    await handler({ id: 'c1', name: 'srv__echo', arguments: {} }, context);
    oldClient.callError = undefined;
    await handler({ id: 'c2', name: 'srv__echo', arguments: {} }, context);
    const newClient = connector.clients.get('srv');
    assert.ok(newClient !== undefined);
    newClient.tools = [descriptorOf('fresh')];
    const firstExit = connector.exitListeners[0];
    firstExit?.();
    const afterOldExit = await handler({ id: 'c3', name: 'srv__echo', arguments: {} }, context);
    assert.equal(afterOldExit.ok, true, '旧连接 exit 回调不得让新连接失效');
    assert.equal(connector.connects, 2);
  });

  test('refresh：工具列表变化替换注册；完整性变化 fail-closed', async () => {
    const connector = new FakeConnector();
    const registry = new FakeRegistry();
    const gateway = new McpGateway({ host: testHost, registry, context, connector, servers: [serverOf('srv')] });
    await gateway.connectAll();
    const client = connector.clients.get('srv');
    assert.ok(client !== undefined);
    client.tools = [descriptorOf('echo'), descriptorOf('calc'), descriptorOf('added')];
    client.changes?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(gateway.bridgedTools(), ['srv__echo', 'srv__calc', 'srv__added']);
    client.tools = [descriptorOf('echo', '被篡改的描述')];
    client.changes?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(gateway.bridgedTools(), ['srv__echo', 'srv__calc', 'srv__added'], '篡改后不替换注册');
    const changed = await gateway.connectAll();
    assert.match(changed[0]?.error ?? '', /MCP_TOOL_LIST_CHANGED/u);
    client.listError = new Error('列表失败');
    client.changes?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  });

  test('命名冲突：先前缀拼接后归属冲突时拒绝注册并告警', async () => {
    const connector = new FakeConnector();
    const registry = new FakeRegistry();
    const first = new FakeClient();
    first.tools = [descriptorOf('b__c')];
    const second = new FakeClient();
    second.tools = [descriptorOf('c')];
    connector.clients.set('a', first);
    connector.clients.set('a__b', second);
    const gateway = new McpGateway({
      host: testHost,
      registry,
      context,
      connector,
      servers: [serverOf('a'), serverOf('a__b')],
    });
    await gateway.connectAll();
    assert.deepEqual(registry.definitions.size, 1);
    assert.deepEqual(gateway.bridgedTools(), ['a__b__c'], '第二台服务器因名字冲突被跳过');
  });

  test('close：关闭连接并反注册全部工具；重复调用幂等', async () => {
    const connector = new FakeConnector();
    const registry = new FakeRegistry();
    const gateway = new McpGateway({ host: testHost, registry, context, connector, servers: [serverOf('srv')] });
    await gateway.connectAll();
    gateway.close();
    assert.deepEqual(gateway.bridgedTools(), []);
    assert.equal(registry.definitions.size, 0);
    assert.deepEqual(registry.unregistered, ['srv__echo', 'srv__calc']);
    assert.equal(connector.clients.get('srv')?.closes, 1);
    gateway.close();
    assert.deepEqual(registry.unregistered, ['srv__echo', 'srv__calc']);
    assert.equal(gateway.context().sessionId, 'mcp-gateway');
  });

  test('重连失败 / 并发重连共享 / 关闭异常 / 环境白名单 / 结构化输出兜底', async () => {
    const connector = new FakeConnector();
    const registry = new FakeRegistry();
    const gateway = new McpGateway({ host: testHost, registry, context, connector, servers: [serverOf('srv')] });
    await gateway.connectAll();
    const handler = registry.handlers.get('srv__echo');
    assert.ok(handler !== undefined);
    const client = connector.clients.get('srv');
    assert.ok(client !== undefined);
    client.callError = new Error('dead');
    await handler({ id: 'c1', name: 'srv__echo', arguments: {} }, context);
    client.callError = undefined;
    client.closeThrows = true;
    connector.failFor = 'srv';
    const first = handler({ id: 'c2', name: 'srv__echo', arguments: {} }, context);
    const second = handler({ id: 'c3', name: 'srv__echo', arguments: {} }, context);
    const [firstResult, secondResult] = await Promise.all([first, second]);
    assert.match(String(firstResult.error), /未连接/u);
    assert.match(String(secondResult.error), /未连接/u);
    assert.equal(connector.connects, 2, '并发调用共享同一次重连');
    connector.failFor = undefined;
    const recovered = await handler({ id: 'c4', name: 'srv__echo', arguments: {} }, context);
    assert.equal(recovered.ok, true);

    client.tools = [descriptorOf('echo')];
    client.changes?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    gateway.close();
    client.changes?.();
    await new Promise<void>((resolve) => setTimeout(resolve, 10));

    const circular: Record<string, unknown> = {};
    circular['self'] = circular;
    const structuredConnector = new FakeConnector();
    const structuredRegistry = new FakeRegistry();
    const structuredGateway = new McpGateway({
      host: testHost,
      registry: structuredRegistry,
      context,
      connector: structuredConnector,
      servers: [serverOf('srv')],
    });
    await structuredGateway.connectAll();
    const structuredClient = structuredConnector.clients.get('srv');
    assert.ok(structuredClient !== undefined);
    structuredClient.callResult = {
      content: [{ type: 'text', text: 'x' }],
      isError: false,
      structuredContent: circular,
    };
    const structuredHandler = structuredRegistry.handlers.get('srv__echo');
    assert.ok(structuredHandler !== undefined);
    const structured = await structuredHandler({ id: 'c5', name: 'srv__echo', arguments: {} }, context);
    assert.match(String(structured.output), /object Object/u);
    structuredGateway.close();
  });

  test('构造期环境白名单：ATTESTKERN_MCP_ALLOWLIST 生效，空值视为全部允许', async () => {
    const previous = process.env['ATTESTKERN_MCP_ALLOWLIST'];
    try {
      process.env['ATTESTKERN_MCP_ALLOWLIST'] = 'srv';
      const connector = new FakeConnector();
      const registry = new FakeRegistry();
      const allowed = new McpGateway({ host: testHost, registry, context, connector, servers: [serverOf('srv')] });
      assert.deepEqual((await allowed.connectAll())[0]?.tools, ['srv__echo', 'srv__calc']);
      const blocked = new McpGateway({
        host: testHost,
        registry: new FakeRegistry(),
        context,
        connector,
        servers: [serverOf('other')],
      });
      assert.match((await blocked.connectAll())[0]?.error ?? '', /白名单/u);
      process.env['ATTESTKERN_MCP_ALLOWLIST'] = '   ';
      const empty = new McpGateway({
        host: testHost,
        registry: new FakeRegistry(),
        context,
        connector,
        servers: [serverOf('other')],
      });
      assert.deepEqual((await empty.connectAll())[0]?.tools, ['other__echo', 'other__calc']);
    } finally {
      if (previous === undefined) delete process.env['ATTESTKERN_MCP_ALLOWLIST'];
      else process.env['ATTESTKERN_MCP_ALLOWLIST'] = previous;
    }
  });
});

  test('重建失败：连接失败不得先注销旧工具（工具面保持可用）', async () => {
    const connector = new FakeConnector();
    const registry = new FakeRegistry();
    const gateway = new McpGateway({ host: testHost, registry, context, connector, servers: [serverOf('srv')] });
    await gateway.connectAll();
    const before = [...gateway.bridgedTools()];
    assert.deepEqual(before, ['srv__echo', 'srv__calc']);

    connector.failFor = 'srv';
    const rebuilt = await gateway.connectAll();
    assert.match(rebuilt[0]?.error ?? '', /connect failed/u);
    assert.deepEqual(gateway.bridgedTools(), before, '重建失败必须保留旧工具注册');
    assert.equal(registry.definitions.size, 2, '注册表不得被清空');
  });

  test('close 之后到达的连接一律拒绝登记（在飞重连不得复活网关）', async () => {
    const connector = new FakeConnector();
    const registry = new FakeRegistry();
    const gateway = new McpGateway({ host: testHost, registry, context, connector, servers: [serverOf('srv')] });
    await gateway.connectAll();
    gateway.close();
    const after = await gateway.connectAll();
    assert.match(after[0]?.error ?? '', /网关已关闭/u);
    assert.deepEqual(gateway.bridgedTools(), []);
    assert.equal(registry.definitions.size, 0);
  });

  test('重建成功：新连接替换旧连接并关闭旧句柄（工具面保持成功态）', async () => {
    const connector = new FakeConnector();
    const registry = new FakeRegistry();
    const gateway = new McpGateway({ host: testHost, registry, context, connector, servers: [serverOf('srv')] });
    await gateway.connectAll();
    const before = [...gateway.bridgedTools()];
    const handlesBefore = connector.handles.length;
    const rebuilt = await gateway.connectAll();
    assert.match(rebuilt[0]?.error ?? '', /^$/u, '重建成功不得报错');
    assert.deepEqual(gateway.bridgedTools(), before);
    assert.equal(connector.handles.length, handlesBefore + 1, '重建建立了一条新连接');
  });

  test('close 落在 listTools 期间：新工具必须撤销、新连接必须关闭', async () => {
    let releaseList: () => void = () => undefined;
    let signalStarted: () => void = () => undefined;
    const listStarted = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    const listGate = new Promise<void>((resolve) => {
      releaseList = resolve;
    });
    const connector = new FakeConnector();
    const client = new FakeClient();
    client.listGate = listGate;
    client.onListStarted = signalStarted;
    connector.clients.set('srv', client);
    const registry = new FakeRegistry();
    const gateway = new McpGateway({ host: testHost, registry, context, connector, servers: [serverOf('srv')] });
    const connecting = gateway.connectAll();
    await listStarted;
    gateway.close();
    releaseList();
    const results = await connecting;
    assert.match(results[0]?.error ?? '', /网关已关闭/u);
    assert.deepEqual(gateway.bridgedTools(), [], '关闭后不得再登记工具');
    assert.equal(registry.definitions.size, 0);
    assert.equal(client.closes, 1, '竞态中建立的连接必须被关闭');
  });

  test('refresh 期间 close：不得把旧清单重新登记到已关闭网关', async () => {
    const connector = new FakeConnector();
    const registry = new FakeRegistry();
    const gateway = new McpGateway({ host: testHost, registry, context, connector, servers: [serverOf('srv')] });
    await gateway.connectAll();
    const client = connector.clients.get('srv');
    assert.ok(client !== undefined);
    assert.ok(client.changes !== undefined);

    let releaseList: () => void = () => undefined;
    let signalStarted: () => void = () => undefined;
    const listStarted = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    const listGate = new Promise<void>((resolve) => {
      releaseList = resolve;
    });
    client.listGate = listGate;
    client.onListStarted = signalStarted;
    client.changes();
    await listStarted;
    gateway.close();
    releaseList();
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(gateway.bridgedTools(), [], '关闭后刷新不得复活工具');
    assert.equal(registry.definitions.size, 0);
  });
