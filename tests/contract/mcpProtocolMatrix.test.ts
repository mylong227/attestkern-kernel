/**
 * MCP 协议版本矩阵契约（A1，2026-12-10 审计收口）。
 *
 * 判据：
 * 1. 服务端能力宣告只含 2026-07-28（SUPPORTED_VERSIONS 单一真源）；
 * 2. 协商器：缺省/显式 v2 → stateless-v2；legacy/auto/未知值 → fail-closed 拒绝；
 * 3. 请求 `_meta`：缺 _meta / 缺版本 / 带不支持版本 → 机读错误（-32602 / -32022），绝非 500；
 * 4. legacy 常量 2025-06-18 仍在（双栈兼容窗口）但不在 SUPPORTED_VERSIONS 内；
 * 5. 无状态客户端 meta 恒携带 v2 版本键。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { McpProtocol } from '../../src/protocols/mcp/mcpProtocol.ts';
import { McpProtocolNegotiator } from '../../src/protocols/mcp/mcpProtocolNegotiator.ts';
import { McpRequestContext } from '../../src/protocols/mcp/mcpRequestContext.ts';
import { McpStatelessRequestMeta } from '../../src/protocols/mcp/mcpStatelessRequestMeta.ts';
import type { McpStatelessMetaOptions } from '../../src/protocols/mcp/mcpStatelessRequestMeta/mcpStatelessMetaOptions.ts';

test('矩阵 ①：SUPPORTED_VERSIONS 单一真源 = [2026-07-28]，legacy 不在内', () => {
  assert.deepEqual([...McpProtocol.SUPPORTED_VERSIONS], [McpProtocol.PROTOCOL_VERSION_V2]);
  assert.equal(McpProtocol.PROTOCOL_VERSION_V2, '2026-07-28');
  assert.equal(McpProtocol.PROTOCOL_VERSION, '2025-06-18');
  assert.ok(!McpProtocol.SUPPORTED_VERSIONS.includes(McpProtocol.PROTOCOL_VERSION), 'legacy 版本不再宣告');
});

test('矩阵 ②：协商器缺省/显式 v2 放行；legacy/auto/未知值 fail-closed 拒绝', () => {
  assert.equal(McpProtocolNegotiator.select({}), 'stateless-v2');
  assert.equal(McpProtocolNegotiator.select({ OMNI_MCP_PROTOCOL: '2026-07-28' }), 'stateless-v2');
  for (const bad of ['legacy', 'auto', '2025-06-18', 'unknown']) {
    assert.throws(() => McpProtocolNegotiator.select({ OMNI_MCP_PROTOCOL: bad }), /仅支持 2026-07-28/u);
  }
  assert.equal(McpProtocolNegotiator.supports(McpProtocol.PROTOCOL_VERSION_V2), true);
  assert.equal(McpProtocolNegotiator.supports(McpProtocol.PROTOCOL_VERSION), false);
});

test('矩阵 ③：请求 _meta 缺失/缺版本/带不支持版本 → 机读错误（-32602/-32022）', () => {
  // 缺整个 _meta → -32602
  assert.throws(
    () => McpRequestContext.parse({}),
    (error: { readonly code?: unknown }) => error.code === -32602,
  );
  // 缺版本键 → -32602
  assert.throws(
    () => McpRequestContext.parse({ _meta: {} }),
    (error: { readonly code?: unknown }) => error.code === -32602,
  );
  // legacy 版本 → -32022（版本不支持，带 supported/requested 数据）
  try {
    McpRequestContext.parse({
      _meta: {
        'io.modelcontextprotocol/protocolVersion': '2025-06-18',
        'io.modelcontextprotocol/clientCapabilities': {},
      },
    });
    assert.fail('legacy 版本必须被拒');
  } catch (error) {
    const e = error as { readonly code?: unknown; readonly data?: { readonly supported?: readonly string[]; readonly requested?: string } };
    assert.equal(e.code, -32022);
    assert.deepEqual(e.data?.supported, ['2026-07-28']);
    assert.equal(e.data?.requested, '2025-06-18');
  }
});

test('矩阵 ④：无状态客户端 meta 恒携带 v2 版本键（客户端发出的每一请求）', () => {
  const options: McpStatelessMetaOptions = { clientName: 'matrix', clientVersion: '0.0.0' };
  const meta = new McpStatelessRequestMeta(options).build();
  assert.equal(meta['io.modelcontextprotocol/protocolVersion'], '2026-07-28');
  // 该 meta 必须能被服务端 McpRequestContext.parse 接受（两端版本闭环）
  const parsed = McpRequestContext.parse({
    _meta: {
      'io.modelcontextprotocol/protocolVersion': meta['io.modelcontextprotocol/protocolVersion'],
      'io.modelcontextprotocol/clientCapabilities': meta['io.modelcontextprotocol/clientCapabilities'],
    },
  });
  assert.equal(parsed.protocolVersion, '2026-07-28');
});
