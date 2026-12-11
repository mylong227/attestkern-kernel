/**
 * `SdkMcpServerAdapter` 覆盖率补测（wave2 / browser-mcp）。
 *
 * 使用官方 SDK 的 `InMemoryTransport` 双端直连（进程内、无网络、无子进程），
 * 验证工具注册 / schema 映射 / 结果映射与传输注入。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { Client, InMemoryTransport } from '@modelcontextprotocol/client';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../src/contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';
import type { ToolResult } from '../../../../src/contracts/ports/tool/tool/toolResult.ts';
import { SdkMcpServerAdapter } from '../../../../src/kernel/adapters/mcp/sdkMcpServerAdapter.ts';

class FakeToolPort implements ToolPort {
  public readonly name = 'fake-tools';
  public readonly seen: { readonly call: ToolCall; readonly context: ToolContext }[] = [];
  private readonly defs: readonly ToolDefinition[];

  public constructor(defs: readonly ToolDefinition[]) {
    this.defs = defs;
  }

  public list(): readonly ToolDefinition[] {
    return this.defs;
  }

  public async execute(call: ToolCall, context: ToolContext): Promise<ToolResult> {
    this.seen.push({ call, context });
    if (call.name === 'boom') return { callId: call.id, ok: false, error: '远端工具失败' };
    if (call.name === 'silent-fail') return { callId: call.id, ok: false };
    if (call.name === 'empty-output') return { callId: call.id, ok: true };
    return { callId: call.id, ok: true, output: `echo:${call.name}` };
  }
}

const DEFS: readonly ToolDefinition[] = [
  {
    name: 'typed',
    description: '全部 JSON Schema 标量类型',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: '文本参数' },
        count: { type: 'number' },
        integer: { type: 'integer' },
        flag: { type: 'boolean' },
        list: { type: 'array' },
        record: { type: 'object' },
        anything: {},
      },
      required: ['text'],
    },
  },
  { name: 'boom', description: '失败工具', parameters: { type: 'object', properties: {} } },
  { name: 'silent-fail', description: '无错误文案', parameters: { type: 'object', properties: {} } },
  { name: 'empty-output', description: '无输出', parameters: { type: 'object', properties: {} } },
];

const adapterOf = (
  port: FakeToolPort,
  sessionId?: () => string,
): SdkMcpServerAdapter =>
  sessionId === undefined
    ? new SdkMcpServerAdapter(port, { name: 'attestkern', version: '0.1.0' })
    : new SdkMcpServerAdapter(port, { name: 'attestkern', version: '0.1.0' }, sessionId);

const textOf = (content: readonly unknown[]): string =>
  content
    .map((block) => (block as { readonly text?: string }).text ?? '')
    .join('');

test('协议常量：版本声明与 2026-07-28 支持判定', () => {
  assert.match(SdkMcpServerAdapter.PROTOCOL_VERSION, /^\d{4}-\d{2}-\d{2}$/u);
  assert.ok(SdkMcpServerAdapter.SUPPORTED_PROTOCOL_VERSIONS.length > 0);
  // 不写死 true：判定必须与 SDK 实际声明一致（当前安装的 2.4.0 只到 2025-11-25）。
  assert.equal(
    SdkMcpServerAdapter.supportsProtocol20260728(),
    SdkMcpServerAdapter.SUPPORTED_PROTOCOL_VERSIONS.includes('2026-07-28'),
  );
});

test('connectInMemory：工具发现 / schema 映射 / 工具执行往返', async () => {
  const port = new FakeToolPort(DEFS);
  const pair = await adapterOf(port).connectInMemory();
  try {
    const serverInfo = pair.client.getServerVersion();
    assert.equal(serverInfo?.name, 'attestkern');
    assert.equal(serverInfo?.version, '0.1.0');

    const { tools } = await pair.client.listTools();
    assert.deepEqual(
      tools.map((tool) => tool.name).sort(),
      ['boom', 'empty-output', 'silent-fail', 'typed'],
    );
    const typed = tools.find((tool) => tool.name === 'typed');
    assert.equal(typed?.description, '全部 JSON Schema 标量类型');
    assert.deepEqual(typed?.inputSchema.required, ['text']);
    assert.ok((typed?.inputSchema.properties ?? {})['text']);
    assert.equal(
      ((typed?.inputSchema.properties ?? {})['text'] as { readonly description?: string }).description,
      '文本参数',
    );

    const result = await pair.client.callTool({
      name: 'typed',
      arguments: {
        text: 'hello',
        count: 1.5,
        integer: 2,
        flag: true,
        list: [1, 'two'],
        record: { k: 'v' },
        anything: { nested: true },
      },
    });
    assert.ok(!result.isError);
    assert.equal(textOf(result.content), 'echo:typed');
    assert.equal(port.seen.length, 1);
    assert.match(port.seen[0]?.call.id ?? '', /^mcp-sdk-/u);
    assert.equal(port.seen[0]?.call.name, 'typed');
    assert.equal(port.seen[0]?.context.sessionId, 'mcp-sdk');
    assert.equal(port.seen[0]?.context.workspaceRoot, process.cwd());
  } finally {
    await pair.close();
  }
});

test('callTool：失败 / 无错误文案 / 无输出分别映射为 isError 与兜底文本', async () => {
  const port = new FakeToolPort(DEFS);
  const pair = await adapterOf(port).connectInMemory();
  try {
    const failed = await pair.client.callTool({ name: 'boom', arguments: {} });
    assert.equal(failed.isError, true);
    assert.equal(textOf(failed.content), '远端工具失败');

    const silent = await pair.client.callTool({ name: 'silent-fail', arguments: {} });
    assert.equal(silent.isError, true);
    assert.equal(textOf(silent.content), '未知错误');

    const empty = await pair.client.callTool({ name: 'empty-output', arguments: {} });
    assert.ok(!empty.isError);
    assert.equal(textOf(empty.content), '');
  } finally {
    await pair.close();
  }
});

test('会话 id 供给器：注入值进入 ToolContext', async () => {
  const port = new FakeToolPort(DEFS);
  const pair = await adapterOf(port, () => 'session-42').connectInMemory();
  try {
    await pair.client.callTool({ name: 'empty-output', arguments: {} });
    assert.equal(port.seen[0]?.context.sessionId, 'session-42');
  } finally {
    await pair.close();
  }
});

test('schema 映射：属性 spec 为 null 时退回 z.unknown 而非抛错', async () => {
  const malformed = {
    name: 'malformed',
    description: '空 spec',
    parameters: { type: 'object', properties: { broken: null } },
  } as unknown as ToolDefinition;
  const pair = await adapterOf(new FakeToolPort([malformed])).connectInMemory();
  try {
    const result = await pair.client.callTool({
      name: 'malformed',
      arguments: { broken: { anything: true } },
    });
    assert.ok(!result.isError);
    assert.equal(textOf(result.content), 'echo:malformed');
  } finally {
    await pair.close();
  }
});

test('connectTransport：注入官方传输后由调用方客户端直连', async () => {
  const port = new FakeToolPort(DEFS);
  const adapter = adapterOf(port);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await adapter.connectTransport(serverTransport);
  const client = new Client({ name: 'external', version: '9.9.9' }, { versionNegotiation: { mode: { pin: '2026-07-28' } } });
  await client.connect(clientTransport);
  try {
    const { tools } = await client.listTools();
    assert.equal(tools.length, 4);
    const result = await client.callTool({ name: 'empty-output', arguments: {} });
    assert.ok(!result.isError);
  } finally {
    await client.close();
  }
});
