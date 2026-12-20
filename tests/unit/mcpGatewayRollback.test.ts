/**
 * McpGateway 工具清单替换的原子性回归（阶段3步骤3.4-a 覆盖率补测）。
 *
 * 安全语义（src/protocols/mcp/mcpGateway.ts#replaceTools）：工具清单变更必须
 * 「整份生效或旧清单不变」。prepareTools 只校验清单内部与归属冲突，外部 registry
 * 的同名占位只能在 register 时暴露；此时必须把旧清单原样装回，不能留下半份新清单。
 * 本测试走 connectAll → onToolsChanged 真实回调路径验证回滚。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { McpGateway } from '../../src/protocols/mcp/mcpGateway.ts';
import type { McpClientPort } from '../../src/contracts/ports/mcp/mcpClientPort.ts';
import type { McpConnectionHandle, McpConnectorPort } from '../../src/contracts/ports/mcp/mcpConnectorPort.ts';
import type { McpToolDescriptor } from '../../src/contracts/ports/mcp/mcpProtocolTypes.ts';
import type { McpServerConfig } from '../../src/contracts/ports/mcp/mcpServerConfig.ts';
import type { ToolContext } from '../../src/contracts/ports/tool/tool/toolContext.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolResult } from '../../src/contracts/ports/tool/tool/toolResult.ts';
import type { ToolRegistryPort } from '../../src/contracts/ports/tool/toolRegistryPort.ts';
import { testHost } from '../fixtures/testHost.ts';

const context: ToolContext = { sessionId: 'sess-rollback' } as ToolContext;
const descriptorOf = (name: string): McpToolDescriptor => ({
  name,
  description: '工具',
  inputSchema: { type: 'object', properties: {} },
});

/** 有记忆的注册表：重名即抛错，支持外部预置工具名。 */
class MemoryRegistry implements ToolRegistryPort {
  public readonly handlers = new Map<string, (call: ToolCall, ctx: ToolContext) => Promise<ToolResult>>();

  public constructor(preoccupied: readonly string[] = []) {
    for (const name of preoccupied) {
      this.handlers.set(name, async () => ({ callId: 'stub', ok: true, output: '' }));
    }
  }

  public register(
    definition: { readonly name: string },
    handler: (call: ToolCall, ctx: ToolContext) => Promise<ToolResult>,
  ): void {
    if (this.handlers.has(definition.name)) {
      throw new Error(`工具重复注册: ${definition.name}`);
    }
    this.handlers.set(definition.name, handler);
  }

  public unregister(name: string): boolean {
    return this.handlers.delete(name);
  }

  public names(): readonly string[] {
    return [...this.handlers.keys()].sort();
  }
}

test('McpGateway：工具清单替换失败时旧清单原样装回（原子性）', async () => {
  let changed: (() => void) | undefined;
  let lists = 0;
  const first: readonly McpToolDescriptor[] = [descriptorOf('tool-a')];
  // 第二次清单多出 tool-b，其拼接名 srv-a__tool-b 会被外部 registry 占位 —— register 抛错触发回滚。
  const second: readonly McpToolDescriptor[] = [descriptorOf('tool-a'), descriptorOf('tool-b')];
  const client: McpClientPort = {
    name: 'fake',
    initialize: async () => ({
      protocolVersion: '2025-06-18',
      capabilities: {},
      serverInfo: { name: 'srv', version: '1' },
    }),
    listTools: async () => {
      lists += 1;
      return lists === 1 ? first : second;
    },
    callTool: async () => ({ content: [] }),
    onToolsChanged: (cb: () => void) => {
      changed = cb;
    },
    close: () => undefined,
  } as unknown as McpClientPort;
  const connector: McpConnectorPort = {
    connect: async () =>
      ({ client, close: () => undefined, info: undefined }) as unknown as McpConnectionHandle,
  } as unknown as McpConnectorPort;

  const registry = new MemoryRegistry();
  const gateway = new McpGateway({
    host: testHost,
    registry,
    context,
    servers: [{ name: 'srv-a', command: 'cmd', args: [] } as McpServerConfig],
    connector,
    allowedServers: ['srv-a'],
  });
  await gateway.connectAll();

  const before = [...gateway.bridgedTools()];
  assert.deepEqual(before, ['srv-a__tool-a']);

  // 会话中途外部登记了 srv-a__tool-b：第二次清单注册时撞名抛错 → 触发回滚。
  registry.register({ name: 'srv-a__tool-b' }, async () => ({ callId: 'external', ok: true, output: '' }));

  // 触发工具清单变更：第二次 register 撞上外部占位 → restoreTools 把第一次清单装回。
  assert.ok(changed !== undefined, 'onToolsChanged 回调应已注册');
  changed?.();
  // onToolsChanged 内部是异步重连，微任务结算后断言。
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual([...gateway.bridgedTools()].sort(), before, '回滚后旧清单应原样保留，不得留半份');
  assert.equal(lists, 2, '应发生过第二次 listTools');
});
