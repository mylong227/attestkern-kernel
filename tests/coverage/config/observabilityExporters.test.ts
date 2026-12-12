/**
 * 域 B 覆盖补测：observability 导出与接线（OTLP trace / OTLP metrics / 装配 / 命中率聚合）。
 *
 * 判据的共同口径：**可观测性不得反噬业务**——发送失败必须静默，但「静默」必须变成
 * 可断言的计数（`stats()`）与明确的丢弃原因；未配置端点时必须零行为变更（原端口原样返回）。
 *
 * 网络一律用注入的 `fetchImpl` 桩，绝不发真实请求；env 一律注入，不碰 `process.env`。
 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

import type { EventPort } from '../../../src/contracts/ports/runtime/eventPort.ts';
import type { SessionEvent } from '../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import { log } from '../../../src/kernel/util/logger.ts';
import { CacheHitRateCollector } from '../../../src/kernel/observability/cacheHitRateCollector.ts';
import { MetricsCollectingEventPort } from '../../../src/kernel/observability/metricsCollectingEventPort.ts';
import { NoopTraceExporter } from '../../../src/kernel/observability/otlpTraceExporter.ts';
import { OtlpMetricsExporter } from '../../../src/kernel/observability/otlpMetricsExporter.ts';
import { OtlpTraceExporter } from '../../../src/kernel/observability/otlpTraceExporter.ts';
import { TraceCollectingEventPort } from '../../../src/kernel/observability/traceCollectingEventPort.ts';
import { TraceExporterAssembly } from '../../../src/kernel/observability/traceExporterAssembly.ts';
import type { Span } from '../../../src/kernel/observability/otlpTraceExporter.ts';

/** 造一个最小 span（导出器不校验内部形状，只透传）。 */
const spanOf = (name: string): Span =>
  ({
    traceId: 'trace',
    spanId: 'span',
    name,
    startTimeUnixNano: '0',
    endTimeUnixNano: '1',
    attributes: [],
  }) as unknown as Span;

/** 造一个会话事件。 */
const eventOf = (type: SessionEvent['type'], payload: unknown = {}, sessionId = 's1'): SessionEvent =>
  ({
    id: `${type}-1`,
    type,
    sessionId,
    timestamp: new Date(0).toISOString(),
    payload,
  }) as SessionEvent;

/** 收集型事件端口（用于验证透传）。 */
class RecordingPort implements EventPort {
  public readonly name = 'recording';
  public readonly seen: SessionEvent[] = [];
  public flushed = 0;
  public emit(event: SessionEvent): void {
    this.seen.push(event);
  }
  public async flush(): Promise<void> {
    this.flushed += 1;
  }
}

/** 计数型 fetch 桩：记录调用次数与请求体。 */
const fetchStub = (
  response: unknown,
): { impl: typeof fetch; calls: string[] } => {
  const calls: string[] = [];
  const impl = (async (_url: string | URL | Request, init?: RequestInit) => {
    calls.push(String(init?.body ?? ''));
    return response;
  }) as unknown as typeof fetch;
  return { impl, calls };
};

// ---------------------------------------------------------------------------
// OtlpMetricsExporter
// ---------------------------------------------------------------------------

test('OtlpMetricsExporter：同一序列累加，属性区分序列；空缓冲 flush 不发请求', async () => {
  const { impl, calls } = fetchStub({ ok: true });
  const exporter = new OtlpMetricsExporter({ endpoint: 'http://collector/v1/metrics', fetchImpl: impl });
  assert.equal(exporter.name, 'otlp-metrics');

  await exporter.flush();
  assert.equal(calls.length, 0, '没有指标时不得发请求');

  exporter.record('attestkern.tool.calls', 1, { tool: 'shell' });
  exporter.record('attestkern.tool.calls', 2, { tool: 'shell' });
  exporter.record('attestkern.tool.calls', 1, { tool: 'read' });
  exporter.record('attestkern.tokens', 5);
  // 数值属性走 intValue、字符串属性走 stringValue（同一序列里两种都要覆盖）
  exporter.record('attestkern.latency', 1, { ms: 42, tool: 'shell' });
  assert.deepEqual(exporter.stats(), { flushes: 0, dropped: 0, points: 4 });

  await exporter.flush();
  assert.equal(calls.length, 1);
  assert.equal(exporter.stats().flushes, 1);
  const body = JSON.parse(calls[0] ?? '{}') as {
    resourceMetrics: readonly {
      resource: { attributes: readonly { value: { stringValue: string } }[] };
      scopeMetrics: readonly { metrics: readonly { sum: { dataPoints: readonly { asInt: string }[] } }[] }[];
    }[];
  };
  assert.equal(body.resourceMetrics[0]?.resource.attributes[0]?.value.stringValue, 'attestkern');
  const ints = body.resourceMetrics[0]?.scopeMetrics[0]?.metrics.map(
    (metric) => metric.sum.dataPoints[0]?.asInt,
  );
  assert.ok(ints?.includes('3'), '同属性组合应累加为 3');
});

test('OtlpMetricsExporter：HTTP 明确失败与网络异常都计入 dropped（不抛）', async () => {
  const failing = new OtlpMetricsExporter({
    endpoint: 'http://collector/v1/metrics',
    fetchImpl: fetchStub({ ok: false }).impl,
  });
  failing.record('m');
  await failing.flush();
  assert.deepEqual(failing.stats(), { flushes: 0, dropped: 1, points: 1 });

  const throwing = new OtlpMetricsExporter({
    endpoint: 'http://collector/v1/metrics',
    fetchImpl: (async () => {
      throw new Error('ECONNREFUSED');
    }) as unknown as typeof fetch,
  });
  throwing.record('m');
  await throwing.flush();
  assert.equal(throwing.stats().dropped, 1);
  assert.equal(throwing.stats().flushes, 0);
});

test('OtlpMetricsExporter：序列数有界（超过 MAX_SERIES 的新序列计入 dropped，不静默膨胀）', () => {
  const exporter = new OtlpMetricsExporter({
    endpoint: 'http://collector/v1/metrics',
    fetchImpl: fetchStub({ ok: true }).impl,
  });
  for (let i = 0; i < OtlpMetricsExporter.MAX_SERIES; i += 1) {
    exporter.record('m', 1, { callId: `id-${String(i)}` });
  }
  assert.equal(exporter.stats().points, OtlpMetricsExporter.MAX_SERIES);
  exporter.record('m', 1, { callId: 'overflow' });
  const stats = exporter.stats();
  assert.equal(stats.points, OtlpMetricsExporter.MAX_SERIES, '表不得继续增长');
  assert.equal(stats.dropped, 1, '丢弃必须计数（否则「静默」就真的不可见了）');
});

// ---------------------------------------------------------------------------
// OtlpTraceExporter / NoopTraceExporter
// ---------------------------------------------------------------------------

test('OtlpTraceExporter：攒到 maxBatch 才外发；缓冲为空 flush 直接返回', async () => {
  const { impl, calls } = fetchStub({ ok: true });
  const exporter = new OtlpTraceExporter({ endpoint: 'http://collector/v1/traces', maxBatch: 2, fetchImpl: impl });
  assert.equal(exporter.name, 'otlp');

  await exporter.flush();
  assert.equal(calls.length, 0);

  await exporter.export([spanOf('a')]);
  assert.equal(calls.length, 0, '未达批量阈值不发送');
  await exporter.export([spanOf('b')]);
  assert.equal(calls.length, 1, '达阈值立即发送');

  const stats = exporter.stats();
  assert.equal(stats.batchesSent, 1);
  assert.equal(stats.spansSent, 2);
  assert.equal(stats.spansDropped, 0);
  assert.equal(stats.lastDropReason, undefined);
});

test('OtlpTraceExporter：HTTP 失败按状态码记录丢弃原因（含未知状态）', async () => {
  const http500 = new OtlpTraceExporter({
    endpoint: 'http://collector/v1/traces',
    maxBatch: 1,
    fetchImpl: fetchStub({ ok: false, status: 500 }).impl,
  });
  await http500.export([spanOf('a')]);
  assert.deepEqual(http500.stats(), {
    batchesSent: 0,
    batchesDropped: 1,
    spansSent: 0,
    spansDropped: 1,
    lastDropReason: 'http_500',
  });

  const unknownStatus = new OtlpTraceExporter({
    endpoint: 'http://collector/v1/traces',
    maxBatch: 1,
    fetchImpl: fetchStub({ ok: false }).impl,
  });
  await unknownStatus.export([spanOf('a')]);
  assert.equal(unknownStatus.stats().lastDropReason, 'http_unknown');
});

test('OtlpTraceExporter：网络异常静默丢弃但留下可断言计数（可观测性不反噬业务）', async () => {
  const exporter = new OtlpTraceExporter({
    endpoint: 'http://collector/v1/traces',
    maxBatch: 1,
    fetchImpl: (async () => {
      throw new Error('ETIMEDOUT');
    }) as unknown as typeof fetch,
  });
  await assert.doesNotReject(exporter.export([spanOf('a'), spanOf('b')]));
  const stats = exporter.stats();
  assert.equal(stats.batchesDropped, 1);
  assert.equal(stats.spansDropped, 2);
  assert.equal(stats.lastDropReason, 'network');
});

test('OtlpTraceExporter：注入桩返回非 Response（无 ok 字段）时按成功计（兼容既有用法）', async () => {
  const exporter = new OtlpTraceExporter({
    endpoint: 'http://collector/v1/traces',
    maxBatch: 1,
    fetchImpl: fetchStub({}).impl,
  });
  await exporter.export([spanOf('a')]);
  assert.equal(exporter.stats().batchesSent, 1);
});

test('NoopTraceExporter：端口名固定 noop，export/flush 都是无副作用空操作', async () => {
  const exporter = new NoopTraceExporter();
  assert.equal(exporter.name, 'noop');
  await assert.doesNotReject(exporter.export([spanOf('a')]));
  await assert.doesNotReject(exporter.flush());
});

// ---------------------------------------------------------------------------
// TraceExporterAssembly
// ---------------------------------------------------------------------------

test('TraceExporterAssembly：未配置端点时原样返回端口（零行为变更）', () => {
  const port = new RecordingPort();
  assert.equal(TraceExporterAssembly.wrap(port, {}), port);
  assert.equal(TraceExporterAssembly.wrap(port, { OTEL_EXPORTER_OTLP_ENDPOINT: '   ' }), port);
  assert.equal(TraceExporterAssembly.enabled({}), false);
});

test('TraceExporterAssembly：只配 trace 端点 → trace 装饰器；只配 metrics 端点 → metrics 装饰器', () => {
  const port = new RecordingPort();
  const traced = TraceExporterAssembly.wrap(port, {
    OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector/v1/traces',
  });
  assert.equal(traced.name, 'trace-collecting');
  assert.equal(TraceExporterAssembly.enabled({ OTEL_EXPORTER_OTLP_ENDPOINT: 'http://x' }), true);

  const metered = TraceExporterAssembly.wrap(port, {
    OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: 'http://collector/v1/metrics',
  });
  assert.equal(metered.name, 'metrics');
  assert.equal(
    TraceExporterAssembly.enabled({ OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: 'http://x' }),
    true,
  );
});

test('TraceExporterAssembly：两个端点都配时 metrics 包在 trace 外层（事件仍原样透传一次）', () => {
  const port = new RecordingPort();
  const wrapped = TraceExporterAssembly.wrap(port, {
    OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector/v1/traces',
    OTEL_EXPORTER_OTLP_METRICS_ENDPOINT: 'http://collector/v1/metrics',
    ATTESTKERN_OTLP_SERVICE_NAME: 'kernel',
  });
  assert.equal(wrapped.name, 'metrics');
  wrapped.emit(eventOf('model', { usage: { promptTokens: 1, completionTokens: 2 } }));
  assert.equal(port.seen.length, 1, '装饰链只透传，不吞事件');
});

test('TraceExporterAssembly.exporterFor：空端点 → Noop；非空 → OTLP（带 service.name）', () => {
  assert.equal(TraceExporterAssembly.exporterFor('   ', {}).name, 'noop');
  const exporter = TraceExporterAssembly.exporterFor('http://collector/v1/traces', {
    ATTESTKERN_OTLP_SERVICE_NAME: 'kernel',
  });
  assert.equal(exporter.name, 'otlp');
});

// ---------------------------------------------------------------------------
// TraceCollectingEventPort
// ---------------------------------------------------------------------------

test('TraceCollectingEventPort：事件原样透传；会话切换时先冲刷上一会话的 span', async () => {
  const port = new RecordingPort();
  const exported: readonly Span[][] = [];
  const exporter = {
    name: 'stub',
    export: async (spans: readonly Span[]) => {
      (exported as Span[][]).push([...spans]);
    },
    flush: async () => undefined,
  };
  const trace = new TraceCollectingEventPort({ inner: port, exporter });
  assert.equal(trace.name, 'trace-collecting');
  assert.equal(trace.innerName(), 'recording');

  trace.emit(eventOf('tool_call', { callId: 'c1', name: 'shell' }, 's1'));
  trace.emit(eventOf('tool_result', { callId: 'c1', ok: true }, 's1'));
  assert.equal(port.seen.length, 2);
  assert.equal(exported.length, 0, '同一会话内不因为事件到来就外发');

  trace.emit(eventOf('session_meta', { workspace: '/w' }, 's2'));
  assert.equal(exported.length, 1, '切到新会话首条事件时必须冲刷上一会话');
  assert.ok((exported[0] ?? []).some((span) => span.name.startsWith('tool.')));
});

test('TraceCollectingEventPort.flush：无 span 时不调用导出器，但仍 flush 内层端口', async () => {
  let exported = 0;
  let flushed = 0;
  const inner = new RecordingPort();
  const trace = new TraceCollectingEventPort({
    inner,
    exporter: {
      name: 'stub',
      export: async () => {
        exported += 1;
      },
      flush: async () => {
        flushed += 1;
      },
    },
  });
  await trace.flush();
  assert.equal(exported, 0);
  assert.equal(flushed, 0);
assert.equal(inner.flushed, 1, '装饰器不得吞掉内层事件端口的 flush');
});

test('TraceCollectingEventPort：后台冲刷失败只告警，不得变成未处理拒绝', async () => {
  const warnings: string[] = [];
  const spy = vi.spyOn(log, 'warn').mockImplementation((message: string) => {
    warnings.push(message);
  });
  try {
    const inner: EventPort = {
      name: 'failing',
      emit: () => undefined,
      flush: async () => {
        throw new Error('receipts down');
      },
    };
    const trace = new TraceCollectingEventPort({
      inner,
      exporter: { name: 'stub', export: async () => undefined, flush: async () => undefined },
    });
    trace.emit(eventOf('tool_call', { callId: 'c1', name: 'shell' }, 's1'));
    trace.emit(eventOf('tool_result', { callId: 'c1', ok: true }, 's1'));
    trace.emit(eventOf('session_meta', {}, 's2'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.ok(
      warnings.includes('observability.trace.flush_failed'),
      `必须落一条可观测告警，实际：${warnings.join(',')}`,
    );
  } finally {
    spy.mockRestore();
  }
});

// ---------------------------------------------------------------------------
// MetricsCollectingEventPort
// ---------------------------------------------------------------------------

test('MetricsCollectingEventPort：按事件类型/token 计数，工具健康失败才计 error', () => {
  const recorded: string[] = [];
  const exporter = {
    record: (name: string) => {
      recorded.push(name);
    },
    flush: async () => undefined,
  } as unknown as OtlpMetricsExporter;
  const inner = new RecordingPort();
  const port = new MetricsCollectingEventPort({ inner, exporter, flushEvery: 100 });
  assert.equal(port.name, 'metrics');

  port.emit(eventOf('tool_call', { name: 'shell' }));
  // 缺 name 的工具调用按 unknown 归类（避免指标序列因为一个坏事件而丢）
  port.emit(eventOf('tool_call', {}));
  port.emit(eventOf('tool_result', { ok: true }));
  port.emit(eventOf('tool_result', { ok: false, errorCode: 'policy-denial' }));
  port.emit(eventOf('tool_result', { ok: false, error: '策略拒绝：沙箱不允许写 /etc' }));
  port.emit(eventOf('tool_result', { ok: false, exitCode: 1 }));
  port.emit(eventOf('tool_result', { ok: false, error: 'boom' }));
  port.emit(eventOf('model', { usage: { promptTokens: 3, completionTokens: 4 } }));
  assert.equal(inner.seen.length, 8, '事件原样透传');
  assert.equal(recorded.filter((name) => name === 'attestkern.events').length, 8);
  assert.equal(recorded.filter((name) => name === 'attestkern.tool.calls').length, 2);
  assert.equal(
    recorded.filter((name) => name === 'attestkern.tool.errors').length,
    1,
    '策略拒绝与非零退出都不算工具健康失败（否则仪表盘在正常红测时系统性虚高）',
  );
  assert.deepEqual(
    recorded.filter((name) => name.startsWith('attestkern.tokens')),
    ['attestkern.tokens.prompt', 'attestkern.tokens.completion'],
  );
});

test('MetricsCollectingEventPort：达到 flushEvery 时触发批量 flush，flush() 同时冲刷内层端口', async () => {
  let flushes = 0;
  const inner = new RecordingPort();
  const port = new MetricsCollectingEventPort({
    inner,
    exporter: {
      record: () => undefined,
      flush: async () => {
        flushes += 1;
      },
    } as unknown as OtlpMetricsExporter,
    flushEvery: 2,
  });
  port.emit(eventOf('user'));
  assert.equal(flushes, 0);
  port.emit(eventOf('assistant'));
  await Promise.resolve();
  assert.equal(flushes, 1, '攒够批次即 flush');

  await port.flush();
  assert.equal(flushes, 2);
  assert.equal(inner.flushed, 1, '显式 flush 必须连内层端口一起冲刷');
});

// ---------------------------------------------------------------------------
// CacheHitRateCollector
// ---------------------------------------------------------------------------

test('CacheHitRateCollector：按缓存名聚合命中率，快照按名排序', () => {
  const collector = new CacheHitRateCollector();
  assert.deepEqual(collector.snapshot(), {});

  collector.record('b', true);
  collector.record('b', false);
  collector.record('a', true);
  const snapshot = collector.snapshot();
  assert.deepEqual(Object.keys(snapshot), ['a', 'b']);
  assert.deepEqual(snapshot['a'], { hits: 1, misses: 0, samples: 1, hitRate: 1 });
  assert.deepEqual(snapshot['b'], { hits: 1, misses: 1, samples: 2, hitRate: 0.5 });
});

test('CacheHitRateCollector.reset：清空全部计数', () => {
  const collector = new CacheHitRateCollector();
  collector.record('a', true);
collector.reset();
  assert.deepEqual(collector.snapshot(), {});
});
