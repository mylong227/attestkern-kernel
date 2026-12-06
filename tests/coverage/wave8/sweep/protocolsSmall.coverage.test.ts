/**
 * wave8 / cov-ab 清扫 · MCP 协议小件一批（全部注入桩）：
 *
 * - `McpCachePolicy`：非 CacheableResult 方法取字段即抛错（不静默漏字段）；TTL 规整；
 * - `McpContentBlocks`：null/undefined 内容块转述为可读文本（绝不抛 TypeError）；
 * - `McpCompositeInputHandler`：空 handler 列表等价 allow，首个非 allow 立即短路。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { McpCachePolicy } from '../../../../src/protocols/mcp/mcpCachePolicy.ts';
import { McpCompositeInputHandler } from '../../../../src/protocols/mcp/mcpCompositeInputHandler.ts';
import { McpContentBlocks } from '../../../../src/protocols/mcp/mcpContentBlocks.ts';
import { McpProtocol } from '../../../../src/protocols/mcp/mcpProtocol.ts';
import type {
  McpInputRequiredContext,
  McpInputRequiredDecision,
  McpInputRequiredPort,
} from '../../../../src/contracts/ports/mcp/mcpInputRequiredPort.ts';

/** 固定裁决的 MRTR handler 桩。 */
class FixedHandler implements McpInputRequiredPort {
  public readonly name = 'fixed';
  public calls = 0;

  public constructor(private readonly decision: McpInputRequiredDecision) {}

  public async evaluate(): Promise<McpInputRequiredDecision> {
    this.calls += 1;
    return this.decision;
  }
}

const contextOf = (): McpInputRequiredContext => ({}) as McpInputRequiredContext;

test('McpCachePolicy：非可缓存方法取字段直接抛错（不静默给默认值）', () => {
  const policy = new McpCachePolicy({ ttlMs: 1234, cacheScope: 'public' });
  assert.equal(policy.isCacheable(McpProtocol.METHOD_TOOLS_CALL), false);
  assert.throws(() => policy.fieldsFor(McpProtocol.METHOD_TOOLS_CALL), /不是 CacheableResult/u);
  const fields = policy.fieldsFor(McpProtocol.METHOD_TOOLS_LIST);
  assert.equal(fields.ttlMs, 1234);
  assert.equal(fields.cacheScope, 'public');
});

test('McpCachePolicy：perMethod 覆盖 TTL 被取整，负数回落该方法的基线', () => {
  const policy = new McpCachePolicy({
    perMethod: {
      [McpProtocol.METHOD_TOOLS_LIST]: { ttlMs: 1500.9, cacheScope: 'private' },
      [McpProtocol.METHOD_PROMPTS_LIST]: { ttlMs: -1 },
    },
  });
  assert.equal(policy.fieldsFor(McpProtocol.METHOD_TOOLS_LIST).ttlMs, 1500);
  assert.equal(
    policy.fieldsFor(McpProtocol.METHOD_PROMPTS_LIST).ttlMs,
    McpCachePolicy.DEFAULT_TTL_MS,
    '负数不是合法 TTL，回落缺省',
  );
});

test('McpContentBlocks：null/undefined 转述为可读文本，不抛 TypeError', () => {
  assert.match(McpContentBlocks.normalize(null).text, /null/u);
  assert.match(McpContentBlocks.normalize(undefined).text, /undefined/u);
  const unknown = McpContentBlocks.normalize({ type: 'custom', value: 1 });
  assert.equal(unknown.type, 'unknown');
  assert.match(unknown.text, /custom/u);
  assert.deepEqual(McpContentBlocks.normalizeAll('not-array'), []);
});

test('McpCompositeInputHandler：空列表 allow，首个非 allow 短路', async () => {
  const empty = new McpCompositeInputHandler([]);
  assert.deepEqual(await empty.evaluate(contextOf()), { kind: 'allow' });

  const second = new FixedHandler({ kind: 'deny', message: 'no' });
  const first = new FixedHandler({ kind: 'deny', message: 'first' });
  const composite = new McpCompositeInputHandler([first, second]);
  const decision = await composite.evaluate(contextOf());
  assert.equal(decision.kind, 'deny');
  assert.equal(first.calls, 1);
  assert.equal(second.calls, 0, '非 allow 应立即短路');
});
