/**
 * MCP Skills 扩展：skills/list / skills/get + server/discover 能力声明（不注入不声明）。
 */
import { testHost } from '../fixtures/testHost.ts';
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { McpServer } from '../../src/protocols/mcp/mcpServer.ts';
import { McpProtocol } from '../../src/protocols/mcp/mcpProtocol.ts';
import { SkillRegistry } from '../../src/kernel/skill/skillRegistry.ts';
import type { Transport } from '../../src/contracts/ports/server/transport.ts';
import type { RpcMessage } from '../../src/contracts/ports/server/rpcMessage.ts';
import type { ToolPort } from '../../src/contracts/ports/tool/tool/toolPort.ts';

class CaptureTransport implements Transport {
  public readonly messages: RpcMessage[] = [];
  private callback: ((message: RpcMessage) => void) | undefined;

  public send(message: RpcMessage): void {
    this.messages.push(message);
  }

  public onMessage(callback: (message: RpcMessage) => void): void {
    this.callback = callback;
  }

  public emit(message: RpcMessage): void {
    this.callback?.(message);
  }
}

const tools: ToolPort = {
  name: 'test-tools',
  list: () => [],
  execute: async (call) => ({ callId: call.id, ok: true, output: '' }),
};

const registry = (): SkillRegistry => {
  const skills = new SkillRegistry();
  skills.register({
    name: 'pdf-tools',
    description: '处理 PDF',
    instructions: '先读再写。',
    tags: ['pdf'],
    license: 'MIT',
    compatibility: 'codex',
    metadata: { owner: 'platform' },
    allowedTools: ['read_file'],
  });
  return skills;
};

const request = (id: number, method: string, params: Record<string, unknown> = {}): RpcMessage =>
  ({ jsonrpc: '2.0', id, method, params: { _meta: { [McpProtocol.META_PROTOCOL_VERSION]: McpProtocol.PROTOCOL_VERSION_V2, [McpProtocol.META_CLIENT_CAPABILITIES]: {} }, ...params } }) as RpcMessage;

const resultOf = (transport: CaptureTransport): Record<string, unknown> => {
  const last = transport.messages.at(-1) as { result?: Record<string, unknown> } | undefined;
  assert.ok(last?.result !== undefined, '应有 result');
  return last.result;
};

test('MCP Skills：skills/list 与 skills/get 经 McpServer 分发生效', async () => {
  const transport = new CaptureTransport();
  const server = new McpServer({
    host: testHost,
    transport,
    tools,
    context: { sessionId: 'mcp-skills', workspaceRoot: '.' },
    skills: registry(),
  });
  await server.handle(request(1, McpProtocol.METHOD_SKILLS_LIST));
  const list = resultOf(transport) as { skills?: readonly Record<string, unknown>[] };
  assert.equal(list.skills?.length, 1);
  assert.equal(list.skills?.[0]?.['name'], 'pdf-tools');
  assert.equal(list.skills?.[0]?.['license'], 'MIT');
  assert.equal(list.skills?.[0]?.['instructions'], undefined, 'list 不塞正文');

  await server.handle(request(2, McpProtocol.METHOD_SKILLS_GET, { name: 'pdf-tools' }));
  const got = resultOf(transport);
  assert.equal(got['name'], 'pdf-tools');
  assert.equal(got['instructions'], '先读再写。');
});

test('MCP Skills：server/discover 声明扩展；未注入时不声明且 skills/list 不存在', async () => {
  const withSkills = new CaptureTransport();
  const server = new McpServer({
    host: testHost,
    transport: withSkills,
    tools,
    context: { sessionId: 'mcp-skills', workspaceRoot: '.' },
    skills: registry(),
  });
  await server.handle(request(1, McpProtocol.METHOD_SERVER_DISCOVER));
  const discover = resultOf(withSkills) as {
    capabilities?: { extensions?: Record<string, unknown> };
  };
  assert.ok(
    discover.capabilities?.extensions?.[McpProtocol.EXTENSION_SKILLS] !== undefined,
    '应声明 skills 扩展',
  );

  const without = new CaptureTransport();
  const bare = new McpServer({
    host: testHost,
    transport: without,
    tools,
    context: { sessionId: 'mcp-skills', workspaceRoot: '.' },
  });
  await bare.handle(request(1, McpProtocol.METHOD_SERVER_DISCOVER));
  const bareDiscover = resultOf(without) as {
    capabilities?: { extensions?: Record<string, unknown> };
  };
  assert.equal(
    bareDiscover.capabilities?.extensions?.[McpProtocol.EXTENSION_SKILLS],
    undefined,
  );
  await bare.handle(request(2, McpProtocol.METHOD_SKILLS_LIST));
  const error = without.messages.at(-1) as { error?: { code?: number } } | undefined;
  assert.equal(error?.error?.code, McpProtocol.ERROR_METHOD_NOT_FOUND);
});
