/**
 * MCP CTA 互操作：注入 cta 端口后校验 `_meta.ctxIsolation`，缺失/无效即拒；未注入零行为变更。
 */
import { testHost } from '../fixtures/testHost.ts';
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { McpServer } from '../../src/protocols/mcp/mcpServer.ts';
import { McpProtocol } from '../../src/protocols/mcp/mcpProtocol.ts';
import type { Transport } from '../../src/contracts/ports/server/transport.ts';
import type { RpcMessage } from '../../src/contracts/ports/server/rpcMessage.ts';
import type { ToolPort } from '../../src/contracts/ports/tool/tool/toolPort.ts';
import type { McpCtaPort } from '../../src/contracts/ports/mcp/mcpCtaPort.ts';

class CaptureTransport implements Transport {
  public readonly messages: RpcMessage[] = [];
  public send(message: RpcMessage): void {
    this.messages.push(message);
  }
  public onMessage(_callback: (message: RpcMessage) => void): void {}
}

const tools = (executed: { count: number }): ToolPort => ({
  name: 'cta-tools',
  list: () => [{ name: 'write', description: '写', parameters: { type: 'object', properties: {} } }],
  execute: async (call) => {
    executed.count += 1;
    return { callId: call.id, ok: true, output: 'ok' };
  },
});

const cta: McpCtaPort = {
  verify: ({ attestation }) => {
    if (typeof attestation !== 'object' || attestation === null) {
      return { ok: false, code: 'MISSING' };
    }
    const level = (attestation as { taintLatticeLevel?: unknown }).taintLatticeLevel;
    return level === 'TRUSTED_ONLY' ? { ok: true } : { ok: false, code: 'TAINTED' };
  },
};

const call = (id: number, ctxIsolation?: unknown): RpcMessage =>
  ({
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: {
      name: 'write',
      arguments: {},
      _meta: {
        'io.modelcontextprotocol/protocolVersion': '2026-07-28',
        'io.modelcontextprotocol/clientCapabilities': {},
        ...(ctxIsolation !== undefined
          ? { [McpProtocol.META_CTX_ISOLATION]: ctxIsolation }
          : {}),
      },
    },
  }) as RpcMessage;

test('MCP CTA：缺失/污染上下文被拒，可信信封放行', async () => {
  const transport = new CaptureTransport();
  const executed = { count: 0 };
  const server = new McpServer({
    host: testHost,
    transport,
    tools: tools(executed),
    context: { sessionId: 'mcp-cta', workspaceRoot: '.' },
    cta,
  });

  await server.handle(call(1));
  const missing = transport.messages.at(-1) as { error?: { code?: number } } | undefined;
  assert.equal(missing?.error?.code, McpProtocol.ERROR_INVALID_PARAMS);
  assert.equal(executed.count, 0);

  await server.handle(call(2, { taintLatticeLevel: 'UNTRUSTED_INGESTED' }));
  const tainted = transport.messages.at(-1) as { error?: { code?: number } } | undefined;
  assert.equal(tainted?.error?.code, McpProtocol.ERROR_INVALID_PARAMS);
  assert.equal(executed.count, 0);

  await server.handle(call(3, { taintLatticeLevel: 'TRUSTED_ONLY' }));
  assert.equal(executed.count, 1);
});

test('MCP CTA：未注入端口时不检查 `_meta.ctxIsolation`（零行为变更）', async () => {
  const transport = new CaptureTransport();
  const executed = { count: 0 };
  const server = new McpServer({
    host: testHost,
    transport,
    tools: tools(executed),
    context: { sessionId: 'mcp-cta', workspaceRoot: '.' },
  });
  await server.handle(call(1));
  assert.equal(executed.count, 1);
});
