#!/usr/bin/env node
/**
 * 每工具步「全史扫描三连」有界化探针（M120，R21 性能轮）。
 *
 * R21 审计实测：压缩开启下 600 步 warm 15.1ms/步 vs 150 步 7.7ms/步（≈2×）——三处
 * 全史消费随回合事件数线性劣化。本探针把三个分量分开测（8k 事件合成流）——
 *   1. recentOutputsOf：全史正序扫 + slice(-10)（旧）→ 逆序早停（新）；
 *   2. CTA 污点：fromEvents 全史重建（旧 prepare 形态）→ 增量累积器按步喂新事件（新）；
 *   3. collectToolResults 的代理形态：ToolCallPairs 全量索引（旧）→ 逆序直扫（新，含于 1 的口径）。
 *
 * 数据裁决口径（回填 history/RESEARCH-2026-11T.md §1）：三分量合计 8k 事件从 ≈6.5ms/步
 * 收敛到 <0.5ms/步——600 步会话省 ≈4s 且消除线性劣化斜率。
 *
 * 运行：`node scripts/bench/stepScanProbe.ts [事件数]`（需先 npm run build；零依赖）。
 */
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { ThrownError } from '../lib/thrownError.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** 探针合成事件的最小结构面（dist 侧只按这些字段消费）。 */
interface ProbeEvent {
  /** 事件 id。 */
  readonly id: string;
  /** 事件类型。 */
  readonly type: string;
  /** 会话 id。 */
  readonly sessionId: string;
  /** 时间戳（探针只要求同形字符串）。 */
  readonly timestamp: string;
  /** 事件载荷。 */
  readonly payload: Record<string, unknown>;
}

/** dist `ContextTaint` 的最小调用面（探针只测全史重建与增量累积器）。 */
interface ContextTaintSurface {
  /** 全史重建（旧形态）。 */
  fromEvents(events: readonly ProbeEvent[]): unknown;
  /** 会话级增量累积器。 */
  accumulator(): { apply(events: readonly ProbeEvent[]): void };
}

/** dist `ToolOutputLeak` 的最小调用面。 */
interface ToolOutputLeakSurface {
  /** 逆序早停读取最近工具输出。 */
  recentOutputsOf(events: readonly ProbeEvent[]): unknown;
}

/** dist `ToolCallPairs` 的最小调用面。 */
interface ToolCallPairsSurface {
  /** 全量索引。 */
  of(events: readonly ProbeEvent[]): { results(): unknown };
}

/** 动态加载 dist 产物（脚本在 `npm run build` 之后执行），调用点按最小结构面收窄。 */
const importDist = async <T>(relPath: string): Promise<T> => {
  const url = new URL(`file:///${repoRoot.replace(/\\/g, '/')}/dist/${relPath}`);
  try {
    return (await import(url.href)) as T;
  } catch (error) {
    throw new Error(
      `无法加载 dist/${relPath}（${ThrownError.codeOrMessageOf(error)}）。先执行 npm run build。`,
    );
  }
};

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  console.log('用法：node scripts/bench/stepScanProbe.ts [事件数=8000] [批次=100]');
  process.exit(0);
}

const EVENT_COUNT = Number(process.argv[2] ?? 8_000);
const BATCH = Number(process.argv[3] ?? 100);

const { ContextTaint } = await importDist<{ readonly ContextTaint: ContextTaintSurface }>(
  'kernel/security/contextTaint/contextTaint.js',
);
const { ToolOutputLeak } = await importDist<{ readonly ToolOutputLeak: ToolOutputLeakSurface }>(
  'kernel/core/loop/toolOutputLeak.js',
);
const { ToolCallPairs } = await importDist<{ readonly ToolCallPairs: ToolCallPairsSurface }>(
  'kernel/core/toolCallPairs.js',
);

/** 确定性合成事件流：每 3 个事件一组（tool_call → tool_result ok → system），工具名轮换 trust 级。 */
const buildEvents = (count: number): ProbeEvent[] => {
  const events: ProbeEvent[] = [];
  const names = ['read_file', 'web_fetch', 'shell', 'memory_search', 'view_image'];
  let seq = 0;
  const nextId = (): string => `call-${(seq += 1)}`;
  while (events.length < count) {
    const name = names[seq % names.length];
    const callId = nextId();
    events.push({ id: `e${events.length}`, type: 'tool_call', sessionId: 'probe', timestamp: 't', payload: { callId, name } });
    events.push({
      id: `e${events.length}`,
      type: 'tool_result',
      sessionId: 'probe',
      timestamp: 't',
      payload: { callId, ok: true, output: `output-${seq} ${'x'.repeat(200)}` },
    });
    if (events.length < count) {
      events.push({ id: `e${events.length}`, type: 'system', sessionId: 'probe', timestamp: 't', payload: { content: `system-note-${seq}` } });
    }
    seq += 1;
  }
  return events.slice(0, count);
};

const timeUs = (fn: () => unknown, runs = 20): number => {
  fn(); // 预热（快照/缓存路径）
  const t0 = performance.now();
  for (let i = 0; i < runs; i += 1) fn();
  return Math.round(((performance.now() - t0) / runs) * 1000);
};

const events = buildEvents(EVENT_COUNT);
/** 探针报告形状（JSON 输出依赖属性插入序：meta → ① → ②a → ②b → ③ → verdict）。 */
type StepScanReport = {
  meta: { events: number; batch: number };
  recentOutputsOfUs: number;
  ctaFromEventsFullUs: number;
  ctaIncrementalPerBatchUs: number;
  toolCallPairsFullIndexUs: number;
  verdict: { bounded: boolean; linearOld: number };
};
const report = { meta: { events: events.length, batch: BATCH } } as StepScanReport;

// ① recentOutputsOf（M120 后：逆序早停，capflow 闭包每次工具调用读时求值的真实成本）。
report.recentOutputsOfUs = timeUs(() => ToolOutputLeak.recentOutputsOf(events));

// ②a CTA 旧形态代理：每批 fromEvents 全史重建。
report.ctaFromEventsFullUs = timeUs(() => ContextTaint.fromEvents(events), 5);

// ②b CTA 新形态：会话级累积器按步喂增量。前缀数组预生成（排除分配噪声——真实路径
//   allEvents() 走 AppendOnlyEventLog 快照缓存，返回同一引用零拷贝）；状态有 ⇒ 只计一次。
const prefixes: ProbeEvent[][] = [];
for (let end = BATCH; end <= events.length; end += BATCH) prefixes.push(events.slice(0, end));
const acc = ContextTaint.accumulator();
acc.apply([]);
const ctaT0 = performance.now();
for (const prefix of prefixes) acc.apply(prefix);
report.ctaIncrementalPerBatchUs =
  Math.round(((performance.now() - ctaT0) / Math.max(1, prefixes.length)) * 1000);

// ③ collectToolResults 旧形态代理：全量 ToolCallPairs 索引（新实现为逆序直扫，成本 ≈ ①）。
report.toolCallPairsFullIndexUs = timeUs(() => ToolCallPairs.of(events).results(), 5);

report.verdict = {
  bounded: report.recentOutputsOfUs < 500 && report.ctaIncrementalPerBatchUs < 500,
  linearOld: report.ctaFromEventsFullUs,
};

console.log(`[stepScanProbe] @${EVENT_COUNT} 事件：`);
console.log(`  recentOutputsOf（新，逆序早停）      = ${report.recentOutputsOfUs} µs/次`);
console.log(`  CTA fromEvents 全史重建（旧形态）    = ${report.ctaFromEventsFullUs} µs/批`);
console.log(`  CTA 增量累积器（新，${BATCH} 事件/批） = ${report.ctaIncrementalPerBatchUs} µs/批`);
console.log(`  ToolCallPairs 全量索引（旧形态代理） = ${report.toolCallPairsFullIndexUs} µs/次`);
console.log(`\n${JSON.stringify(report, null, 2)}`);
