/**
 * 覆盖率补测：`McpTraceContext`（W3C traceparent 解析/派生与 AsyncLocalStorage 传播）。
 *
 * 断言口径：非法 traceparent 一律 undefined/新根；子 span 保留 trace id 与 flags；
 * `_meta` 注入是纯函数（不改入参）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { McpProtocol } from '../../../../src/protocols/mcp/mcpProtocol.ts';
import { McpTraceContext } from '../../../../src/protocols/mcp/mcpTraceContext.ts';
import type { McpTraceCarrier } from '../../../../src/protocols/mcp/mcpTraceContext.ts';

/** 合法 traceparent。 */
const TRACEPARENT = `00-${'a'.repeat(32)}-${'b'.repeat(16)}-01`;

test('run/current：异步上下文内可见，外部 undefined', async () => {
  assert.equal(McpTraceContext.current(), undefined);
  const carrier: McpTraceCarrier = { traceparent: TRACEPARENT };
  const seen = McpTraceContext.run(carrier, () => McpTraceContext.current());
  assert.deepEqual(seen, carrier);
  const asyncSeen = await McpTraceContext.run(carrier, async () => {
    await Promise.resolve();
    return McpTraceContext.current();
  });
  assert.deepEqual(asyncSeen, carrier);
  assert.equal(McpTraceContext.current(), undefined);
});

test('parse：缺字段 / 非字符串 / 非法 traceparent → undefined', () => {
  assert.equal(McpTraceContext.parse(undefined), undefined);
  assert.equal(McpTraceContext.parse({}), undefined);
  assert.equal(McpTraceContext.parse({ [McpProtocol.META_TRACEPARENT]: 42 }), undefined);
  assert.equal(McpTraceContext.parse({ [McpProtocol.META_TRACEPARENT]: 'bad' }), undefined);
  assert.equal(
    McpTraceContext.parse({ [McpProtocol.META_TRACEPARENT]: `00-${'0'.repeat(32)}-${'b'.repeat(16)}-01` }),
    undefined,
  );
});

test('parse：tracestate/baggage 仅接受非空字符串', () => {
  assert.deepEqual(
    McpTraceContext.parse({
      [McpProtocol.META_TRACEPARENT]: TRACEPARENT,
      [McpProtocol.META_TRACESTATE]: 'vendor=1',
      [McpProtocol.META_BAGGAGE]: 'k=v',
    }),
    { traceparent: TRACEPARENT, tracestate: 'vendor=1', baggage: 'k=v' },
  );
  assert.deepEqual(
    McpTraceContext.parse({
      [McpProtocol.META_TRACEPARENT]: TRACEPARENT,
      [McpProtocol.META_TRACESTATE]: '',
      [McpProtocol.META_BAGGAGE]: 7,
    }),
    { traceparent: TRACEPARENT },
  );
});

test('parse：允许未来版本带额外字段，且容忍首尾空白（载体保留原始串）', () => {
  const raw = ` 00-${'a'.repeat(32)}-${'b'.repeat(16)}-01-extra  `;
  const parsed = McpTraceContext.parse({ [McpProtocol.META_TRACEPARENT]: raw });
  assert.equal(parsed?.traceparent, raw);
  assert.equal(McpTraceContext.traceIdOf(parsed ?? { traceparent: '' }), 'a'.repeat(32));
});

test('fromTraceId：32-hex 原样保留，其余散列为 32-hex；span 为新 16-hex', () => {
  const hex = McpTraceContext.fromTraceId('c'.repeat(32));
  assert.equal(McpTraceContext.traceIdOf(hex), 'c'.repeat(32));
  assert.match(hex.traceparent, /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/u);

  const hashed = McpTraceContext.fromTraceId('uuid-like-trace-id');
  assert.match(McpTraceContext.traceIdOf(hashed) ?? '', /^[0-9a-f]{32}$/u);
  assert.notEqual(McpTraceContext.traceIdOf(hashed), 'c'.repeat(32));
});

test('root：随机新根；child：同 trace id、新 span id、保留 flags/tracestate/baggage', () => {
  const root = McpTraceContext.root();
  assert.match(root.traceparent, /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/u);

  const parent: McpTraceCarrier = {
    traceparent: `00-${'d'.repeat(32)}-${'e'.repeat(16)}-aa`,
    tracestate: 'vendor=2',
    baggage: 'k=v',
  };
  const child = McpTraceContext.child(parent);
  assert.match(child.traceparent, /^00-[0-9a-f]{32}-[0-9a-f]{16}-aa$/u);
  assert.equal(McpTraceContext.traceIdOf(child), 'd'.repeat(32));
  assert.notEqual(child.traceparent.split('-')[2], 'e'.repeat(16));
  assert.equal(child.tracestate, 'vendor=2');
  assert.equal(child.baggage, 'k=v');

  const bare = McpTraceContext.child({ traceparent: TRACEPARENT });
  assert.equal('tracestate' in bare, false);
  assert.equal('baggage' in bare, false);
});

test('child：父载体非法 → 回落为新根', () => {
  const child = McpTraceContext.child({ traceparent: 'not-a-traceparent', baggage: 'k=v' });
  assert.match(child.traceparent, /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/u);
  assert.equal('baggage' in child, false);
});

test('inject：返回新对象，保留原键与可选 tracestate/baggage', () => {
  const meta = { other: 1 };
  const injected = McpTraceContext.inject(meta, {
    traceparent: TRACEPARENT,
    tracestate: 'vendor=1',
    baggage: 'k=v',
  });
  assert.deepEqual(injected, {
    other: 1,
    [McpProtocol.META_TRACEPARENT]: TRACEPARENT,
    [McpProtocol.META_TRACESTATE]: 'vendor=1',
    [McpProtocol.META_BAGGAGE]: 'k=v',
  });
  assert.deepEqual(meta, { other: 1 });

  const minimal = McpTraceContext.inject(undefined, { traceparent: TRACEPARENT });
  assert.deepEqual(minimal, { [McpProtocol.META_TRACEPARENT]: TRACEPARENT });
});

test('traceIdOf：非法载体返回 undefined', () => {
  assert.equal(McpTraceContext.traceIdOf({ traceparent: 'bad' }), undefined);
  assert.equal(McpTraceContext.traceIdOf({ traceparent: TRACEPARENT }), 'a'.repeat(32));
});

test('partsOf 边界：全零 span id / 大写十六进制 / 空串 均拒绝', () => {
  assert.equal(McpTraceContext.parse({ [McpProtocol.META_TRACEPARENT]: `00-${'a'.repeat(32)}-${'0'.repeat(16)}-01` }), undefined);
  assert.equal(McpTraceContext.parse({ [McpProtocol.META_TRACEPARENT]: TRACEPARENT.toUpperCase() }), undefined);
  assert.equal(McpTraceContext.parse({ [McpProtocol.META_TRACEPARENT]: '' }), undefined);
});
