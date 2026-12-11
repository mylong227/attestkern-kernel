/**
 * wave6 清扫 · OTLP span 构造器（`observability/traceSpanBuilder.ts`）。
 *
 * 补齐既有判据未走到的出口：未识别事件类型的 default、tool_call 缺字段、
 * tool_result 缺 callId / 无对应 call、session_meta 的 manifest 字段守卫、
 * 以及正常配对后的 span 汇总与 drain 幂等。
 *
 * 纯事件输入，无 IO、无网络。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { TraceSpanBuilder } from '../../../../src/kernel/observability/traceSpanBuilder.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';

let seq = 0;

/** 造会话事件。 */
const eventOf = (
  type: SessionEvent['type'],
  payload: unknown,
  sessionId = 'sess-1',
): SessionEvent => {
  seq += 1;
  return {
    id: `e-${String(seq)}`,
    type,
    sessionId,
    timestamp: '2026-11-08T12:00:00.000Z',
    seq,
    payload: payload as SessionEvent['payload'],
  };
};

/** 固定 id 的构造器（断言确定性）。 */
const builderOf = (): TraceSpanBuilder => {
  let n = 0;
  return new TraceSpanBuilder({
    traceIdFactory: () => 'trace-fixed',
    spanIdFactory: () => {
      n += 1;
      return `span-${String(n)}`;
    },
  });
};

test('TraceSpanBuilder：未识别类型 / tool_call 缺字段 / tool_result 缺 callId 或无对应 call 都不产出', () => {
  const builder = builderOf();
  builder.consume(eventOf('user', { content: 'hi' }));
  builder.consume(eventOf('tool_call', { name: 'read_file' }));
  builder.consume(eventOf('tool_call', { callId: 'c1' }));
  builder.consume(eventOf('tool_result', { ok: true }));
  builder.consume(eventOf('tool_result', { callId: 'orphan', ok: true }));
  assert.equal(builder.hasPending(), false);
  assert.deepEqual(builder.drain(), []);
});

test('TraceSpanBuilder：tool_call + tool_result 配对产出 span，model 累计 token，drain 汇总', () => {
  const builder = builderOf();
  builder.consume(eventOf('tool_call', { callId: 'c1', name: 'read_file' }));
  builder.consume(eventOf('tool_result', { callId: 'c1', ok: true }));
  builder.consume(
    eventOf('model', {
      model: 'm1',
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      timing: { startedAtMs: 1_000, durationMs: 20, outcome: 'ok', attempts: 1 },
    }),
  );
  const spans = builder.drain();
  const names = spans.map((span) => span.name);
  assert.deepEqual(names, ['tool.read_file', 'model.m1', 'session']);
  const session = spans.find((span) => span.name === 'session');
  assert.ok(session !== undefined);
  const toolCalls = (session.attributes ?? []).find((attribute) => attribute.key === 'session.tool_calls');
  assert.deepEqual(toolCalls?.value, { intValue: '1' });

  assert.deepEqual(builder.drain(), [], '第二次 drain 不重复上报');
});

test('TraceSpanBuilder：session_meta 的 manifest 缺 exposureMode 时整条丢弃（fail-silent 不伪造 span）', () => {
  const builder = builderOf();
  builder.consume(eventOf('model', { model: 'm', usage: { totalTokens: 1 } }));
  builder.consume(
    eventOf('session_meta', {
      manifest: {
        promptHash: 'p',
        toolHash: 't',
        model: 'm',
        toolCount: 1,
        planMode: false,
      },
    }),
  );
  const spans = builder.drain();
  assert.deepEqual(spans.map((span) => span.name), ['model.m', 'session']);
  assert.equal(spans.some((span) => span.name === 'invoke_agent'), false);

  const notObject = builderOf();
  notObject.consume(eventOf('session_meta', { manifest: 'nope' }));
  assert.deepEqual(notObject.drain(), []);
});

test('TraceSpanBuilder：合法 manifest 会额外产出 invoke_agent span（drain 后清空）', () => {
  const builder = builderOf();
  builder.consume(eventOf('model', { model: 'm', usage: { totalTokens: 1 } }));
  builder.consume(
    eventOf('session_meta', {
      manifest: {
        promptHash: 'p',
        toolHash: 't',
        model: 'm',
        toolCount: 2,
        planMode: false,
        exposureMode: 'auto',
      },
    }),
  );
  const first = builder.drain();
  assert.ok(first.some((span) => span.name === 'invoke_agent'));
  assert.deepEqual(builder.drain(), []);
});
