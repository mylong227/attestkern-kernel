/**
 * `TraceSpanBuilder` 判据（2026-11-15）：会话事件 → OTLP span 的配对与窗口语义。
 *
 * 为什么单列：telemetry 属于 env/选项门控的观测面，此前只有 semconv 键集判据，
 * 没有任何判据验证「tool_call 与 tool_result 是否真的配对」「未闭合调用是否被伪造」
 * 「drain 的增量窗口是否会把旧计数重复上报」。这些错了不会让主流程红，只会让 trace 静默失真。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { TraceSpanBuilder } from '../../src/kernel/observability/traceSpanBuilder.ts';
import {
  GEN_AI_KEYS,
  GEN_AI_OPERATIONS,
  LEGACY_KEYS,
} from '../../src/kernel/observability/genAiSemconv.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';

const T0 = '2026-01-01T00:00:00.000Z';
const T1 = '2026-01-01T00:00:01.000Z';

/** 最小事件构造（只带 span 构造器实际读取的字段）。 */
const eventOf = (type: SessionEvent['type'], payload: unknown, timestamp = T0): SessionEvent => ({
  id: `e-${type}-${timestamp}`,
  type,
  sessionId: 's1',
  timestamp,
  payload,
});

/** 取属性值（不存在即断言失败，避免 optional 链吞掉缺失）。 */
const attrOf = (span: { attributes?: readonly { key: string; value: { stringValue?: string; intValue?: string } }[] }, key: string) => {
  const found = span.attributes?.find((attribute) => attribute.key === key);
  assert.ok(found !== undefined, `span 缺少属性 ${key}`);
  return found.value;
};

const builderWith = (): TraceSpanBuilder => {
  let seq = 0;
  return new TraceSpanBuilder({
    traceIdFactory: () => 'trace-1',
    spanIdFactory: () => `span-${String((seq += 1))}`,
  });
};

test('无效时间戳仍生成可解析的工具跨度时间', () => {
  const builder = builderWith();
  builder.consume(eventOf('tool_call', { callId: 'bad-time', name: 'read_file' }, 'invalid'));
  builder.consume(eventOf('tool_result', { callId: 'bad-time', ok: true }, 'invalid'));
  const span = builder.drain().find((entry) => entry.name === 'tool.read_file');
  assert.ok(span);
  assert.ok(BigInt(span.endTimeUnixNano) >= BigInt(span.startTimeUnixNano));
});

test('TraceSpanBuilder：tool_call/tool_result 配对成 tool span，并汇总 session', () => {
  const builder = builderWith();
  builder.consume(eventOf('tool_call', { callId: 'c1', name: 'read_file' }, T0));
  builder.consume(eventOf('tool_result', { callId: 'c1', ok: true }, T1));
  assert.equal(builder.hasPending(), true);

  const spans = builder.drain();
  const tool = spans.find((span) => span.name === 'tool.read_file');
  assert.ok(tool !== undefined, `应有 tool.read_file span：${spans.map((s) => s.name).join(', ')}`);
  assert.equal(tool.traceId, 'trace-1');
  assert.equal(tool.startTimeUnixNano, String(Date.parse(T0) * 1e6));
  assert.equal(tool.endTimeUnixNano, String(Date.parse(T1) * 1e6));
  assert.equal(attrOf(tool, GEN_AI_KEYS.toolName).stringValue, 'read_file');
  assert.equal(attrOf(tool, GEN_AI_KEYS.operationName).stringValue, GEN_AI_OPERATIONS.executeTool);
  assert.equal(attrOf(tool, LEGACY_KEYS.toolOk).stringValue, 'true');

  const session = spans.find((span) => span.name === 'session');
  assert.ok(session !== undefined);
  assert.equal(attrOf(session, LEGACY_KEYS.sessionToolCalls).intValue, '1');
  assert.equal(attrOf(session, LEGACY_KEYS.sessionModelCalls).intValue, '0');
  assert.equal(attrOf(session, LEGACY_KEYS.sessionTokens).intValue, '0');
  assert.equal(builder.hasPending(), false);
});

test('TraceSpanBuilder：未闭合调用不产出 span（宁缺不伪造），迟到结果仍可配对', () => {
  const builder = builderWith();
  builder.consume(eventOf('tool_call', { callId: 'c1', name: 'shell' }, T0));
  assert.equal(builder.hasPending(), true, '未闭合调用应让 hasPending 为真');
  assert.deepEqual(builder.drain(), [], '没有闭合调用就没有 span，也不发空 session 汇总');
  assert.equal(builder.hasPending(), true, '未闭合调用仍保留在 openCalls（等待迟到结果）');

  // 迟到的结果仍可配对：不因中途 drain 丢掉开放调用。
  builder.consume(eventOf('tool_result', { callId: 'c1', ok: false }, T1));
  const spans = builder.drain();
  const tool = spans.find((span) => span.name === 'tool.shell');
  assert.ok(tool !== undefined, '迟到结果应产出 tool span');
  assert.equal(attrOf(tool, LEGACY_KEYS.toolOk).stringValue, 'false');
});

test('TraceSpanBuilder：model span 带用量，drain 只上报增量窗口', () => {
  const builder = builderWith();
  builder.consume(
    eventOf('model', { model: 'deepseek-v4-flash', usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 } }),
  );
  const first = builder.drain();
  const model = first.find((span) => span.name === 'model.deepseek-v4-flash');
  assert.ok(model !== undefined);
  assert.equal(attrOf(model, GEN_AI_KEYS.usageInputTokens).intValue, '10');
  assert.equal(attrOf(model, GEN_AI_KEYS.usageOutputTokens).intValue, '5');
  const session = first.find((span) => span.name === 'session');
  assert.ok(session !== undefined);
  assert.equal(attrOf(session, LEGACY_KEYS.sessionTokens).intValue, '15');
  assert.equal(attrOf(session, LEGACY_KEYS.sessionModelCalls).intValue, '1');

  assert.deepEqual(builder.drain(), [], '同一窗口不重复上报 session 汇总');

  builder.consume(
    eventOf('model', { model: 'm2', usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } }, T1),
  );
  const second = builder.drain();
  const secondSession = second.find((span) => span.name === 'session');
  assert.ok(secondSession !== undefined);
  assert.equal(attrOf(secondSession, LEGACY_KEYS.sessionTokens).intValue, '2', '第二次 drain 只报增量');
});

test('TraceSpanBuilder：缺 model/usage 时不臆造（unknown + 0）', () => {
  const builder = builderWith();
  builder.consume(eventOf('model', {}));
  const spans = builder.drain();
  const model = spans.find((span) => span.name === 'model.unknown');
  assert.ok(model !== undefined);
  assert.equal(attrOf(model, GEN_AI_KEYS.requestModel).stringValue, 'unknown');
  assert.equal(attrOf(model, GEN_AI_KEYS.usageInputTokens).intValue, '0');
});

test('TraceSpanBuilder：非边界事件（egress/audit 旁路）不改会话、不清在途调用', () => {
  const builder = builderWith();
  builder.consume(eventOf('tool_call', { callId: 'c1', name: 'web_fetch' }, T0));
  // 经代理的 HTTP 调用中间会插一条 egress 审计事件（sessionId 来自旁路/合成域）。
  builder.consume({ ...eventOf('audit', { kind: 'egress', host: 'example.com' }, T0), sessionId: 'egress-1' });
  builder.consume(eventOf('tool_result', { callId: 'c1', ok: true }, T1));
  const spans = builder.drain();
  const tool = spans.find((span) => span.name === 'tool.web_fetch');
  assert.ok(tool !== undefined, `egress 事件不得清掉在途调用：${spans.map((s) => s.name).join(', ')}`);
  const session = spans.find((span) => span.name === 'session');
  assert.ok(session !== undefined);
  assert.equal(attrOf(session, LEGACY_KEYS.sessionId).stringValue, 's1', '会话归属不得被旁路事件改写');
  assert.equal(attrOf(session, LEGACY_KEYS.sessionToolCalls).intValue, '1');

  // 真正的会话边界（新会话 session_meta）仍必须清空上一会话的在途调用。
  const boundary = builderWith();
  boundary.consume(eventOf('tool_call', { callId: 'c2', name: 'shell' }, T0));
  boundary.consume({ ...eventOf('session_meta', {}, T1), sessionId: 's2' });
  boundary.consume({ ...eventOf('tool_result', { callId: 'c2', ok: true }, T1), sessionId: 's2' });
  assert.equal(
    boundary.drain().some((span) => span.name === 'tool.shell'),
    false,
    '会话边界事件才允许清在途调用',
  );
});

test('TraceSpanBuilder：session_meta manifest 三种 exposureMode 都产出 invoke_agent span（M93 校对）', () => {
  for (const exposureMode of ['off', 'plan', 'monotonic']) {
    const builder = builderWith();
    const manifest = {
      model: 'm',
      toolHash: 'h',
      promptHash: 'p',
      toolCount: 1,
      planMode: false,
      exposureMode,
      tools: ['read_file'],
      prompt: '任务',
      policySnapshotHash: 's',
    };
    builder.consume(eventOf('session_meta', { workspace: '/w', manifest }, T0));
    builder.consume(eventOf('tool_call', { callId: 'c1', name: 'read_file' }, T0));
    builder.consume(eventOf('tool_result', { callId: 'c1', ok: true }, T1));
    const spans = builder.drain();
    const agent = spans.find((span) => span.name === 'invoke_agent');
    assert.ok(
      agent !== undefined,
      `exposureMode=${exposureMode} 必须产出 invoke_agent span（枚举硬编码曾把 monotonic 静默丢掉）：${spans.map((s) => s.name).join(', ')}`,
    );
    const found = agent.attributes?.find((attribute) => attribute.key === 'harness.manifest.exposure_mode');
    assert.ok(found?.value.stringValue === exposureMode, 'invoke_agent 应带 exposure_mode 属性且值一致');
  }
});
