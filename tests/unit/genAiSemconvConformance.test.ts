/**
 * GenAI 语义约定（semconv）**一致性锚**（G23 口径声明的机检本体）。
 *
 * 为什么单列：`genAiSemconv.ts` 的注释承诺「升级 `SEMCONV_VERSION` 必须同时复核键集，
 * 那一步会红」——但此前没有任何文件里钉住键集，承诺与机检脱节（CR 判定的「叙事代替机检」）。
 * 本文件把三件事一起钉住：
 *
 * 1. **版本锚**：`SEMCONV_VERSION` 与上游调研口径一致，改它必须改这里；
 * 2. **标准键集**：`GEN_AI_KEYS` / `GEN_AI_OPERATIONS` 的键与值逐字固定，少一个/多一个都红；
 * 3. **过渡键集**：`LEGACY_KEYS` 仍在，保证「加字段不改名」不是空话；
 * 4. **真实产出**：`TraceSpanBuilder` 实际发出的 span 必须**全部**用到上面登记的键，
 *    否则「登记了但没人发」与「发了一个没登记的键」都会静默漂移。
 *
 * 离线环境无法实时校验上游（门禁不联网），故可执行的做法是「我们依据的版本 + 我们发的键集 +
 * 我们保留的旧键集」三者一起钉进测试：任一方变动都要显式改测试 ⇒ 强制复核。
 * 这是**版本锚**，不是「实时一致性校验」——不把它伪装成后者。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { TraceSpanBuilder } from '../../src/kernel/observability/traceSpanBuilder.ts';
import {
  GEN_AI_KEYS,
  GEN_AI_OPERATIONS,
  LEGACY_KEYS,
  SEMCONV_VERSION,
} from '../../src/kernel/observability/genAiSemconv.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';

/** 上游版本锚：升级 semconv 必须同时改这里与 `genAiSemconv.ts`（双向复核）。 */
const PINNED_SEMCONV_VERSION = '0.1.0';

/** 标准键集（spans 侧）：键名 → 字面值，逐字固定。 */
const PINNED_GEN_AI_KEYS = {
  operationName: 'gen_ai.operation.name',
  toolName: 'gen_ai.tool.name',
  requestModel: 'gen_ai.request.model',
  responseModel: 'gen_ai.response.model',
  providerName: 'gen_ai.provider.name',
  usageInputTokens: 'gen_ai.usage.input_tokens',
  usageOutputTokens: 'gen_ai.usage.output_tokens',
} as const;

/** well-known 操作名（本仓用到的子集）。 */
const PINNED_GEN_AI_OPERATIONS = {
  chat: 'chat',
  executeTool: 'execute_tool',
  invokeAgent: 'invoke_agent',
} as const;

/** 过渡键集：改名会同时坏掉历史 trace 与查询面板，故逐一钉住。 */
const PINNED_LEGACY_KEYS = {
  sessionId: 'session.id',
  toolName: 'tool.name',
  toolOk: 'tool.ok',
  modelName: 'model.name',
  tokensPrompt: 'tokens.prompt',
  tokensCompletion: 'tokens.completion',
  tokensTotal: 'tokens.total',
  sessionToolCalls: 'session.tool_calls',
  sessionModelCalls: 'session.model_calls',
  sessionTokens: 'session.tokens',
} as const;

/**
 * 本仓**自有**键（非 semconv）：它们刻意不叫 `gen_ai.*`，是导出器的本地观测面。
 *
 * 显式登记是反向断言的前提——「发出去的键都必须在这里或上面三组里」，否则一个新造的
 * `gen_ai.*` 键（看起来标准其实是自造）会静默通过。
 */
const PINNED_LOCAL_KEYS = {
  modelOutcome: 'model.outcome',
  modelUsageReported: 'model.usage_reported',
  modelDurationMs: 'model.durationMs',
  modelContextMs: 'model.contextMs',
  modelFirstChunkMs: 'model.firstChunkMs',
  modelAttempts: 'model.attempts',
  modelCachedPromptTokens: 'model.cachedPromptTokens',
  manifestPromptHash: 'harness.manifest.prompt_hash',
  manifestToolHash: 'harness.manifest.tool_hash',
  manifestToolCount: 'harness.manifest.tool_count',
  manifestPlanMode: 'harness.manifest.plan_mode',
  manifestExposureMode: 'harness.manifest.exposure_mode',
} as const;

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

const builderOf = (): TraceSpanBuilder => {
  let seq = 0;
  return new TraceSpanBuilder({
    traceIdFactory: () => 'trace-1',
    spanIdFactory: () => `span-${String((seq += 1))}`,
  });
};

test('版本锚：SEMCONV_VERSION 与上游调研口径逐字一致', () => {
  assert.equal(SEMCONV_VERSION, PINNED_SEMCONV_VERSION, 'semconv 版本变化必须显式复核键集并同步本锚');
});

test('标准键集：GEN_AI_KEYS 的值与键名逐项固定（少一个/多一个都红）', () => {
  assert.deepEqual(GEN_AI_KEYS, PINNED_GEN_AI_KEYS);
});

test('well-known 操作名：GEN_AI_OPERATIONS 的取值逐字固定', () => {
  assert.deepEqual(GEN_AI_OPERATIONS, PINNED_GEN_AI_OPERATIONS);
});

test('过渡键集：LEGACY_KEYS 全部保留（「加字段不改名」的保证）', () => {
  assert.deepEqual(LEGACY_KEYS, PINNED_LEGACY_KEYS);
});

test('本仓自有键：只允许 model.* / harness.manifest.* 命名空间（防自造 gen_ai.* 键）', () => {
  for (const key of Object.values(PINNED_LOCAL_KEYS)) {
    assert.match(key, /^(?:model\.|harness\.manifest\.)/u, `自有键必须落在登记的命名空间内：${key}`);
    assert.ok(!key.startsWith('gen_ai.'), `自有键不得冒充 semconv 标准键：${key}`);
  }
});

test('真实产出：TraceSpanBuilder 只发登记过的键，且标准键全部真的被发出', () => {
  const builder = builderOf();
  builder.consume(eventOf('session_meta', {}));
  builder.consume(eventOf('tool_call', { callId: 'c1', name: 'read_file' }, T0));
  builder.consume(eventOf('tool_result', { callId: 'c1', ok: true }, T1));
  builder.consume(eventOf('model', {
    model: 'm1',
    usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, cachedPromptTokens: 2 },
    timing: { outcome: 'ok', durationMs: 100, contextMs: 10, firstChunkMs: 20, attempts: 1 },
  }, T1));
  const spans = builder.drain();
  assert.ok(spans.length >= 3, `应至少产出工具/模型/会话三条 span，实得 ${String(spans.length)}`);

  const registered = new Set<string>([
    ...Object.values(GEN_AI_KEYS),
    ...Object.values(LEGACY_KEYS),
    ...Object.values(PINNED_LOCAL_KEYS),
  ]);
  const emitted = new Set<string>();
  for (const span of spans) {
    for (const attribute of span.attributes ?? []) {
      emitted.add(attribute.key);
    }
  }

  // 反向：发出去的键必须都登记过（防「自造看起来标准的键」）。
  const unregistered = [...emitted].filter((key) => !registered.has(key));
  assert.deepEqual(unregistered, [], `存在未登记的 span 属性键：${unregistered.join(', ')}`);

  // 正向：标准键必须**真的被发出**（防「登记了但没人发」）。
  const standard = Object.values(GEN_AI_KEYS);
  const missing = standard.filter((key) => !emitted.has(key));
  assert.deepEqual(missing, [], `标准键未真正出现在 span 上：${missing.join(', ')}`);

  // 过渡键同理：保留 ≠ 只写在常量里。
  const legacyMissing = Object.values(LEGACY_KEYS).filter((key) => !emitted.has(key));
  assert.deepEqual(legacyMissing, [], `过渡键未真正出现在 span 上：${legacyMissing.join(', ')}`);

  // 操作名取值必须来自 well-known 集合（防拼写漂移）。
  const wellKnown = new Set<string>(Object.values(GEN_AI_OPERATIONS));
  const operationNames = spans
    .flatMap((span) => span.attributes ?? [])
    .filter((attribute) => attribute.key === GEN_AI_KEYS.operationName)
    .map((attribute) => attribute.value.stringValue);
  assert.ok(operationNames.length > 0, '至少应有一条 span 带 gen_ai.operation.name');
  for (const name of operationNames) {
    assert.ok(name !== undefined && wellKnown.has(name), `操作名不在 well-known 集合内：${String(name)}`);
  }
});
