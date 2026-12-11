#!/usr/bin/env node
/**
 * 仓内性能/内存基准（M8 调研层）：内核自身效率与内存的可复现量化。
 *
 * 背景：2026-11-03 审计（底稿已归档）指出历史性能结论全部引用仓外已删除的 evals/reports 目录，
 * 不可复现。本脚本是测量层的最小闭环——同一组探针在优化前后跑出可 diff 的数字，
 * 调研结论与优化验收都以它为准（判据见 history/RESEARCH-2026-11.md）。
 *
 * 运行：`npm run bench`（= build + `node --expose-gc scripts/bench/run.ts`）。
 * 输出：人类可读表 + JSON；`--out <file>` 时把 JSON 落盘（前后对照用，不入库）。
 *
 * 设计约束（对齐 BOUNDARY「不新增公开面」与本仓零依赖纪律）：
 * - 零第三方依赖：node:perf_hooks + process.memoryUsage + `--expose-gc`（内存探针必需）。
 * - 测量对象是 **dist 产物**（测的是发布物而非源码）；dist 缺失即 fail-closed 提示先 build。
 * - 确定性：脚本化模型 + 线性同余伪随机负载；无网络、无子进程、无真实时钟依赖，
 *   因此数字的波动只来自被测代码本身。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { ThrownError } from '../lib/thrownError.ts';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** 探针侧事件的最小结构面（内核按 type/payload 消费；探针只转移引用）。 */
type BenchEvent = Record<string, unknown>;

/** 线性同余伪随机源（每次调用返回 32 位无符号整数）。 */
type Rng = () => number;

/** dist `AppendOnlyEventLog` 实例的最小调用面。 */
interface EventLogSurface {
  /** 追加一条事件。 */
  append(event: BenchEvent): void;
  /** 事件条数。 */
  size(): number;
  /** 全量浅拷贝。 */
  all(): BenchEvent[];
  /** 快照（稳态 O(1) 引用返回）。 */
  snapshot(): BenchEvent[];
}

/** dist `eventFactory` 的最小调用面。 */
interface EventFactorySurface {
  /** 用户消息事件。 */
  user(sessionId: string, text: string): BenchEvent;
  /** 工具调用事件。 */
  toolCall(sessionId: string, callId: string, name: string, args: Record<string, unknown>): BenchEvent;
  /** 工具结果事件。 */
  toolResult(sessionId: string, callId: string, ok: boolean, output: string): BenchEvent;
}

/** 脚本化模型的单步输出（工具调用或最终文本）。 */
type BenchModelOutput =
  | {
      readonly toolCalls: readonly {
        readonly id: string;
        readonly name: string;
        readonly arguments: Record<string, unknown>;
      }[];
    }
  | { readonly text: string };

/** 脚本化模型的最小端口面（`ConfigFactory.build` 只按 ModelPort 消费）。 */
interface BenchScriptedModel {
  /** 适配器名。 */
  readonly name: string;
  /** 生成一次输出。 */
  generate(): Promise<BenchModelOutput>;
}

/** 工具调用的最小结构面（工具 handler 只读 id 与入参）。 */
interface BenchToolCall {
  /** 调用 id。 */
  readonly id: string;
  /** 入参。 */
  readonly arguments?: { readonly n?: unknown; readonly text?: unknown };
}

/** `extraTools` 元素的最小结构面。 */
interface BenchToolSpec {
  /** 工具定义。 */
  readonly definition: {
    readonly name: string;
    readonly description: string;
    readonly parameters: Record<string, unknown>;
  };
  /** 工具 handler。 */
  handler(call: BenchToolCall): Promise<{ callId: string; ok: boolean; output: string }>;
}

/** `ConfigFactory.build` 接受的选项面（脚本只填这些字段）。 */
interface BenchConfigOptions {
  /** 工作区根。 */
  readonly workspaceRoot: string;
  /** 步数上限。 */
  readonly maxSteps: number;
  /** 模型端口。 */
  readonly model: BenchScriptedModel;
  /** 存储端口。 */
  readonly storage: unknown;
  /** 事件端口。 */
  readonly events: unknown;
  /** 审批端口。 */
  readonly approvals: unknown;
  /** 沙箱端口。 */
  readonly sandbox: unknown;
  /** 额外工具。 */
  readonly extraTools: readonly BenchToolSpec[];
  /** 危险适配器组合的显式风险承认（基准刻意跑最坏形态）。 */
  readonly riskAcknowledgement: string;
}

/** 一次 e2e 会话的测量结果。 */
interface E2eSessionResult {
  /** 总耗时（ms，取整）。 */
  readonly totalMs: number;
  /** 实际步数。 */
  readonly steps: number | null;
  /** 每步耗时（ms）。 */
  readonly msPerStep: number | null;
}

/** 内存滞留采样点。 */
interface RetentionSample {
  /** 已累计事件数。 */
  readonly events: number;
  /** 活跃堆（MB）。 */
  readonly heapMb: number;
}

/** 一次长会话内存滞留记录。 */
interface RetentionRecord {
  /** 会话前基线堆（MB）。 */
  readonly baselineHeapMb: number;
  /** 会话中采样点。 */
  readonly samples: RetentionSample[];
  /** 转录体积（MB）。 */
  readonly transcriptMb: number;
  /** 会话中段相对基线的增量（MB）。 */
  readonly midSessionGrowthMb: number | null;
  /** 会话中段滞留比（增量 / 转录体积）。 */
  readonly midSessionRatio: number | null;
  /** 任务后残留（MB）。 */
  readonly postTaskResidueMb: number;
  /** 实际步数。 */
  readonly steps: number | null;
}

/** 基准报告（JSON 落盘形状）。 */
interface BenchReport {
  /** 环境元信息。 */
  readonly meta: {
    readonly node: string;
    readonly platform: string;
    readonly date: string;
    readonly contextWindowEnv: string | null;
  };
  /** 探针名 → 探针结果（诊断行，只做 JSON 序列化）。 */
  readonly probes: Record<string, unknown>;
}

/** 动态加载 dist 产物（脚本在 `npm run build` 之后执行），调用点按最小结构面收窄。 */
const importDist = async <T>(relPath: string): Promise<T> => {
  const url = new URL(`file:///${repoRoot.replace(/\\/g, '/')}/dist/${relPath}`);
  try {
    return (await import(url.href)) as T;
  } catch (error) {
    throw new Error(
      `基准脚本无法加载 dist/${relPath}（${ThrownError.codeOrMessageOf(error)}）。先执行 npm run build。`,
    );
  }
}

if (typeof global.gc !== 'function') {
  console.error('内存探针需要 --expose-gc：用 npm run bench 运行（已带该参数）。');
  process.exit(1);
}

/** 强制 GC（`--expose-gc` 已由入口守卫；这里再取一次以保留窄化类型）。 */
const forceGc = (): void => {
  const gc = global.gc;
  if (gc === undefined) throw new Error('基准探针需要 --expose-gc');
  gc();
};

const { AppendOnlyEventLog } = await importDist<{ readonly AppendOnlyEventLog: new () => EventLogSurface }>(
  'kernel/core/appendOnlyEventLog.js',
);
const { eventFactory } = await importDist<{ readonly eventFactory: EventFactorySurface }>(
  'kernel/core/eventFactory.js',
);
// 保留与原始探针同一份 dist 模块图（该导出于本文件未使用，但加载顺序/体量属于测量环境）。
const { ContextCompactor } = await importDist<{ readonly ContextCompactor: unknown }>(
  'kernel/context/contextCompactor.js',
);
const { CompactionStateCodec } = await importDist<{
  readonly CompactionStateCodec: { headFingerprint(messages: readonly unknown[]): unknown };
}>('kernel/context/compactionStateCodec.js');
const { ToolExposurePlanner } = await importDist<{
  readonly ToolExposurePlanner: { schemaTextOf(parameters: unknown): unknown };
}>('kernel/core/toolExposurePlanner.js');
const { Bm25MemoryIndex } = await importDist<{
  readonly Bm25MemoryIndex: new () => { index(doc: BenchMemoryDoc): void };
}>('kernel/adapters/retrieval/bm25MemoryIndex.js');
const { RetrievalContextSupply } = await importDist<{
  readonly RetrievalContextSupply: new (options: {
    readonly retrieval: { index(doc: BenchMemoryDoc): void };
    readonly policy: { readonly mode: string; readonly maxSnippets: number; readonly maxTokens: number };
    readonly estimatorOf: (text: string) => number;
  }) => { supply(request: { readonly events: readonly BenchEvent[] }): Promise<readonly unknown[]> };
}>('kernel/context/retrievalContextSupply.js');
const {
  Agent,
  AutoApproval,
  ConfigFactory,
  MemoryStorage,
  PassthroughSandbox,
  Runtime,
  SilentEventPort,
} = await importDist<{
  readonly Agent: new (runtime: unknown) => { runTask(prompt: string): Promise<{ readonly steps?: number }> };
  readonly AutoApproval: new () => unknown;
  readonly ConfigFactory: { build(options: BenchConfigOptions): unknown };
  readonly MemoryStorage: new () => unknown;
  readonly PassthroughSandbox: new () => unknown;
  readonly Runtime: { createRuntime(config: unknown): Promise<unknown> };
  readonly SilentEventPort: new () => unknown;
}>('index.js');

/** 检索索引入库文档的最小结构面。 */
interface BenchMemoryDoc {
  /** 文档 id。 */
  readonly id: string;
  /** 会话 id。 */
  readonly sessionId: string;
  /** 会话内序号。 */
  readonly seq: number;
  /** 角色。 */
  readonly role: 'user' | 'assistant';
  /** 文档正文。 */
  readonly text: string;
  /** 时间戳。 */
  readonly ts: string;
}

// ---------------------------------------------------------------------------
// 确定性负载：线性同余伪随机（LCG），种子固定 ⇒ 文本内容逐次运行完全一致。
// ---------------------------------------------------------------------------

/** 固定种子的确定性字节流生成器（16 字节/次，字母表 a-z0-9）。 */
const makeRng = (seed: number): Rng => {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s;
  };
}

/** 生成约 `chars` 个字符的确定性伪随机文本（词状，非乱码，避免被当噪声裁剪）。 */
const fill = (chars: number, rng: Rng): string => {
  const words: string[] = [];
  let n = 0;
  while (n < chars) {
    const len = 3 + (rng() % 6);
    let word = '';
    for (let i = 0; i < len; i++) word += 'abcdefghijklmnopqrstuvwxyz0123456789'[rng() % 36];
    words.push(word);
    n += len + 1;
  }
  return words.join(' ');
}

// ---------------------------------------------------------------------------
// e2e 夹具：脚本化模型 + 纯进程内回声工具（无子进程、无网络，只喂内核主管线）。
// ---------------------------------------------------------------------------

const E2E_STEPS = 150;
/** 每步工具入参文本量（字符）：撑起事件流体积，让长会话成本显现。 */
const ARG_CHARS = 600;
/** 每步工具结果文本量（字符）：工具结果是事件流的大头。 */
const RESULT_CHARS = 1024;
/** 内存探针会话步数（比 perStep 长：转录体积越大，滞留比的相对噪声越小）。 */
const RETENTION_STEPS = 400;
/** 内存探针重复次数（取中位数：单次 GC/堆分段噪声在 1MB 尺度可达 ±30%）。 */
const RETENTION_RUNS = 3;

/** 脚本化模型：前 K-1 步各返回一次 `bench_echo` 工具调用（入参逐次变化，避开 LoopGuard 重复判），第 K 步返回最终文本。 */
const scriptedModel = (steps: number, rng: Rng): BenchScriptedModel => {
  let call = 0;
  return {
    name: 'bench-scripted',
    async generate() {
      call += 1;
      if (call < steps) {
        return {
          toolCalls: [
            {
              id: `bench_call_${call}`,
              name: 'bench_echo',
              arguments: { n: call, text: fill(ARG_CHARS, rng) },
            },
          ],
        };
      }
      return { text: `任务完成：已执行 ${steps - 1} 次基准回声。` };
    },
  };
}

/** 纯进程内回声工具：确定性输出（嵌入序号），读类语义，零外部副作用。 */
const benchEchoTool: BenchToolSpec = {
  definition: {
    name: 'bench_echo',
    description: '基准专用回声工具：返回确定性文本（仓内性能基准，无副作用）',
    parameters: {
      type: 'object',
      properties: { n: { type: 'number' }, text: { type: 'string' } },
      required: ['n'],
    },
  },
  handler: async (call) => {
    const rawN = call.arguments?.n;
    const n = typeof rawN === 'number' ? rawN : 0;
    const rng = makeRng(0xbeef + n);
    return {
      callId: call.id,
      ok: true,
      output: `echo#${n} ${fill(RESULT_CHARS, rng)}`,
    };
  },
};

/** e2e 会话配置：小窗口（8192）逼出压缩路径——指纹/游标/投影复用只在长会话+压缩下高频运转。 */
const e2eConfig = (events: unknown, steps: number = E2E_STEPS): unknown => {
  return ConfigFactory.build({
    workspaceRoot: repoRoot,
    maxSteps: steps + 10,
    model: scriptedModel(steps, makeRng(42)),
    storage: new MemoryStorage(),
    events,
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    // 基准脚本刻意用「放权审批 × 非隔离沙箱」的最坏形态；组合裁决要求显式承认风险。
    riskAcknowledgement: 'unsafe-adapter-combination',
    extraTools: [benchEchoTool],
  });
}

/**
 * 在受控 env 下运行一个 e2e 会话并返回耗时。
 *
 * 归因矩阵的原理：内核的三个重子系统各有公开旋钮（运维口径，非测试后门）——
 * `ATTESTKERN_REPO_MAP=0` 关 repo-map、`ATTESTKERN_TOOL_EXPOSURE=off` 关工具暴露规划、
 * `ATTESTKERN_CONTEXT_WINDOW` 调大后压缩不再触发。逐项关闭后的耗时差即该子系统的每步贡献。
 * @param overrides env 覆盖（键值为 null 时删除该变量）。
 * @returns 总耗时与步数。
 */
const runE2eSession = async (overrides: Record<string, string | null>): Promise<E2eSessionResult> => {
  const saved = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(overrides)) {
    saved.set(key, process.env[key]);
    if (value === null) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    const t0 = performance.now();
    const config = e2eConfig(new SilentEventPort());
    const agent = new Agent(await Runtime.createRuntime(config));
    const result = await agent.runTask('基准任务：反复调用回声工具，最后给一句总结');
    const ms = performance.now() - t0;
    return { totalMs: Math.round(ms), steps: result.steps ?? null, msPerStep: result.steps ? +(ms / result.steps).toFixed(2) : null };
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

// ---------------------------------------------------------------------------
// 探针 1（micro）：AppendOnlyEventLog.all() 全量浅拷贝 —— P0 的隔离量化。
// ---------------------------------------------------------------------------

const probeEventLogAll = (): object => {
  const log = new AppendOnlyEventLog();
  const rng = makeRng(7);
  for (let i = 0; i < 2000; i++) {
    log.append(eventFactory.user('bench', fill(80, rng)));
    log.append(eventFactory.toolCall('bench', `c${i}`, 'bench_echo', { n: i, text: fill(ARG_CHARS, rng) }));
    log.append(eventFactory.toolResult('bench', `c${i}`, true, `echo#${i} ${fill(RESULT_CHARS, rng)}`));
  }
  const eventCount = log.size();
  // 预热 20 次（JIT），正式测 100 次——稳态成本，即每步 allEvents() 消费的真实开销。
  for (let i = 0; i < 20; i++) log.all();
  const iterations = 100;
  const t0 = performance.now();
  let copied = 0;
  for (let i = 0; i < iterations; i++) copied += log.all().length;
  const ms = performance.now() - t0;
  // P0 后的内部读路径：失效即重建快照（稳态命中 = O(1) 引用返回）。
  for (let i = 0; i < 20; i++) log.snapshot();
  const t1 = performance.now();
  for (let i = 0; i < iterations; i++) log.snapshot();
  const msSnapshot = performance.now() - t1;
  return {
    eventCount,
    iterations,
    msPerCall: +(ms / iterations).toFixed(4),
    snapshotMsPerCall: +(msSnapshot / iterations).toFixed(5),
    eventsCopiedPerSec: Math.round((copied / ms) * 1000),
  };
}

// ---------------------------------------------------------------------------
// 探针 2（micro）：headFingerprint 稳态成本 —— P1-2（查缓存前的 toolCalls 重序列化）。
// ---------------------------------------------------------------------------

const probeHeadFingerprint = (): object => {
  const rng = makeRng(11);
  const messages: unknown[] = [];
  for (let i = 0; i < 400; i++) {
    if (i % 3 === 1) {
      // ⅓ 的消息带 toolCalls（10 个调用 × ~200B 入参）：压缩前缀里 assistant 工具消息的典型密度。
      messages.push({
        role: 'assistant',
        content: '',
        toolCalls: Array.from({ length: 10 }, (_, k) => ({
          id: `call_${i}_${k}`,
          name: 'bench_echo',
          arguments: { n: k, text: fill(200, rng) },
        })),
      });
    } else {
      messages.push({ role: i % 2 === 0 ? 'user' : 'tool', content: fill(300, rng), toolCallId: i % 2 === 1 ? `t${i}` : undefined });
    }
  }
  // 稳态：同一消息数组每步被重新指纹（压缩游标复用时 tryReuseState/resolveSummarySeed 都走这里）。
  // 修复前：每轮对每条带 toolCalls 的消息无条件 JSON.stringify；修复后：WeakMap 命中即短路。
  // 2026-11-14 修：指纹计算已从 ContextCompactor 迁至 CompactionStateCodec（纯计算拆分）。
  for (let i = 0; i < 5; i++) CompactionStateCodec.headFingerprint(messages);
  const rounds = 100;
  const t0 = performance.now();
  for (let i = 0; i < rounds; i++) CompactionStateCodec.headFingerprint(messages);
  const ms = performance.now() - t0;
  return { messageCount: messages.length, rounds, msPerRound: +(ms / rounds).toFixed(4) };
}

// ---------------------------------------------------------------------------
// 探针 3（micro）：工具 schema 每步双序列化 —— P1-3（exposeByRelevance + boundBySchemaBudget）。
// ---------------------------------------------------------------------------

const probeSchemaStringify = (): object => {
  const rng = makeRng(13);
  // 30 个工具 × 嵌套 schema（40 个属性 + 一层对象嵌套）：MCP/插件接入后可见集的典型规模。
  const tools = Array.from({ length: 30 }, (_, i) => ({
    name: `bench_tool_${i}`,
    description: fill(120, rng),
    parameters: {
      type: 'object',
      properties: Object.fromEntries(
        Array.from({ length: 40 }, (_, k) => [
          `field_${k}`,
          k % 10 === 0
            ? { type: 'object', properties: { inner: { type: 'string' }, flag: { type: 'boolean' } } }
            : { type: k % 3 === 0 ? 'string' : k % 3 === 1 ? 'number' : 'boolean' },
        ]),
      ),
      required: ['field_0', 'field_1'],
    },
  }));
  // 测真实路径：内核的两处调用点（toolTexts 语料构建 + schema 预算兜底）都经
  // ToolExposurePlanner.schemaTextOf（参数对象身份缓存，M8-P1）。
  for (let i = 0; i < 10; i++) for (const tool of tools) ToolExposurePlanner.schemaTextOf(tool.parameters);
  const rounds = 200;
  const t0 = performance.now();
  for (let i = 0; i < rounds; i++) {
    for (const tool of tools) ToolExposurePlanner.schemaTextOf(tool.parameters);
    for (const tool of tools) ToolExposurePlanner.schemaTextOf(tool.parameters);
  }
  const ms = performance.now() - t0;
  return { toolCount: tools.length, rounds, msPerRound: +(ms / rounds).toFixed(4) };
}

// ---------------------------------------------------------------------------
// 探针 4（e2e）：150 步完整会话的每步管线耗时 + 子系统归因矩阵
// （SilentEventPort，零观测噪声，不掺 GC；逐项关闭重子系统看耗时差）。
// ---------------------------------------------------------------------------

const probeE2ePerStep = async (): Promise<object> => {
  const variants: Record<string, Record<string, string | null>> = {
    // 全开基线：小窗口让压缩在会话中段启动。
    full: { ATTESTKERN_CONTEXT_WINDOW: '8192' },
    // 关 repo-map：差值 = 每步查询派生 + 语料检索的成本。
    noRepoMap: { ATTESTKERN_CONTEXT_WINDOW: '8192', ATTESTKERN_REPO_MAP: '0' },
    // 关工具暴露规划（BM25 检索 + schema 预算）：差值 = 每步工具集规划的成本。
    noPlan: { ATTESTKERN_CONTEXT_WINDOW: '8192', ATTESTKERN_TOOL_EXPOSURE: 'off' },
    // 默认大窗口（压缩不触发）：差值 = 压缩 + 指纹 + 前缀复用的成本。
    noCompaction: { ATTESTKERN_CONTEXT_WINDOW: null },
  };
  // CorpusIndexCache 是模块级单例（TTL 10min）：第一个会话付一次全仓冷索引，
  // 之后全部热缓存。每个变体跑两轮、报 cold/warm——冷启动与稳态每步各自可比，
  // 变体间 warm 差值才是该子系统的真实每步贡献。
  const variantsOut: Record<string, { cold: E2eSessionResult; warm: E2eSessionResult }> = {};
  for (const [name, overrides] of Object.entries(variants)) {
    const cold = await runE2eSession(overrides);
    const warm = await runE2eSession(overrides);
    variantsOut[name] = { cold, warm };
  }
  return variantsOut;
}

// ---------------------------------------------------------------------------
// 探针 5（e2e）：长会话内存滞留 —— 每 100 个事件强制 GC 后采样 heapUsed，
// 记录「转录多副本」（serializedMessages / 投影缓存 / lastSerialized 等）的滞留增长。
// ---------------------------------------------------------------------------

const probeE2eRetention = async (): Promise<object> => {
  /** 稳定的「真活跃堆」读数：连续 GC 三次取最小（首趟 GC 常漏收未失活对象）。 */
  const stableHeapMb = (): number => {
    let min = Number.POSITIVE_INFINITY;
    for (let i = 0; i < 3; i++) {
      forceGc();
      min = Math.min(min, process.memoryUsage().heapUsed);
    }
    return +(min / 1048576).toFixed(2);
  };
  const samples: RetentionSample[] = [];
  let count = 0;
  let transcriptBytes = 0;
  const samplingPort = {
    name: 'bench-sampling',
    emit(event: BenchEvent): void {
      count += 1;
      // 转录体积：端口看到的事件与事件日志所存是同一批对象，累计 JSON 尺寸即转录总量
      // （retention 探针不计时，这里的序列化成本不影响其他探针的数字）。
      transcriptBytes += JSON.stringify(event).length;
      if (count % 200 === 0) samples.push({ events: count, heapMb: stableHeapMb() });
    },
  };
  process.env.ATTESTKERN_CONTEXT_WINDOW = '8192';
  const runs: RetentionRecord[] = [];
  try {
    for (let run = 0; run < RETENTION_RUNS + 1; run++) {
      count = 0;
      transcriptBytes = 0;
      samples.length = 0;
      forceGc();
      const baselineHeapMb = stableHeapMb();
      const config = e2eConfig(samplingPort, RETENTION_STEPS);
      const agent = new Agent(await Runtime.createRuntime(config));
      const result = await agent.runTask('基准任务：反复调用回声工具，最后给一句总结');
      const finalHeapMb = stableHeapMb();
      const transcriptMb = +(transcriptBytes / 1048576).toFixed(2);
      const lastSample = samples.at(-1);
      const record: RetentionRecord = {
        baselineHeapMb,
        samples: [...samples],
        transcriptMb,
        // **会话中段滞留比**：最后一个采样点（会话进行中）相对基线的增量 / 转录体积——
        // 这才是「转录多副本」的度量；任务结束后会话对象被正常释放，事后量就量不到了。
        midSessionGrowthMb: lastSample === undefined ? null : +(lastSample.heapMb - baselineHeapMb).toFixed(2),
        midSessionRatio:
          lastSample === undefined || transcriptBytes === 0
            ? null
            : +((lastSample.heapMb - baselineHeapMb) / transcriptMb).toFixed(3),
        // 任务后残留（卫生指标）：会话结束 GC 后应趋近 0（session 对象被正常释放）。
        postTaskResidueMb: +(finalHeapMb - baselineHeapMb).toFixed(2),
        steps: result.steps ?? null,
      };
      // 首跑弃用：CorpusIndexCache（模块级单例）在首跑中建全仓索引（本仓 ~2MB），
      // 会把缓存基础设施的体量错记进单会话滞留；与 perStep 探针的冷热分离同理。
      if (run > 0) runs.push(record);
    }
  } finally {
    delete process.env.ATTESTKERN_CONTEXT_WINDOW;
  }
  // 中位数：按会话中段滞留比排序取中位，抗单次运行漂移。
  const byRatio = [...runs].sort((a, b) => (a.midSessionRatio ?? 0) - (b.midSessionRatio ?? 0));
  const median = byRatio[Math.floor(byRatio.length / 2)];
  return { median, runs };
}

// ---------------------------------------------------------------------------
// 探针 6（M62）：检索供给端到端 —— 冷索引构建 + 供给编排稳态（派生→检索→守卫→预算裁剪）。
// ---------------------------------------------------------------------------

const probeRetrievalSupply = async (): Promise<object> => {
  const rng = makeRng(19);
  const docCount = 600;
  const docChars = 400;
  // 冷：600 篇会话文档建 BM25 索引（会话历史检索供给的典型规模）。
  const t0 = performance.now();
  const retrieval = new Bm25MemoryIndex();
  for (let i = 0; i < docCount; i++) {
    retrieval.index({
      id: `doc-${i}`,
      sessionId: 'bench',
      seq: i,
      role: i % 2 === 0 ? 'user' : 'assistant',
      text: fill(docChars, rng),
      ts: '2026-11-14T00:00:00.000Z',
    });
  }
  const indexMs = +(performance.now() - t0).toFixed(1);
  // 热：供给编排端到端（查询派生 + search + 注入守卫 + 预算裁剪），稳态每步成本。
  const log = new AppendOnlyEventLog();
  log.append(eventFactory.user('bench', `bench 供给查询 ${fill(60, rng)}`));
  const events = log.all();
  const supply = new RetrievalContextSupply({
    retrieval,
    policy: { mode: 'bm25', maxSnippets: 4, maxTokens: 600 },
    estimatorOf: (text) => Math.ceil(text.length / 4),
  });
  for (let i = 0; i < 20; i++) await supply.supply({ events });
  const calls = 200;
  const t1 = performance.now();
  let injected = 0;
  for (let i = 0; i < calls; i++) injected += (await supply.supply({ events })).length;
  const ms = performance.now() - t1;
  return {
    docCount,
    docChars,
    indexMs,
    supplyCalls: calls,
    supplyMsPerCall: +(ms / calls).toFixed(4),
    snippetsPerCall: +(injected / calls).toFixed(2),
  };
}

// ---------------------------------------------------------------------------
// 运行器：跑全部探针 → 表格 + JSON（--out 落盘）。
// ---------------------------------------------------------------------------

const parseOut = (argv: readonly string[]): string | undefined => {
  const i = argv.indexOf('--out');
  return i >= 0 && argv[i + 1] ? resolve(process.cwd(), argv[i + 1]) : undefined;
}

const outPath = parseOut(process.argv);
const report: BenchReport = {
  meta: {
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    date: new Date().toISOString(),
    contextWindowEnv: process.env.ATTESTKERN_CONTEXT_WINDOW ?? null,
  },
  probes: {},
};

/** 探针清单：`[名称, 探针函数]`（探针函数同步或异步返回结果对象）。 */
const probes: Array<[string, () => object | Promise<object>]> = [
  ['eventLogAll', probeEventLogAll],
  ['headFingerprint', probeHeadFingerprint],
  ['schemaStringify', probeSchemaStringify],
  ['e2ePerStep', probeE2ePerStep],
  ['e2eRetention', probeE2eRetention],
  ['retrievalSupply', probeRetrievalSupply],
];

for (const [name, fn] of probes) {
  const t0 = performance.now();
  report.probes[name] = await fn();
  const probeMs = Math.round(performance.now() - t0);
  console.log(`[bench] ${name}: ${JSON.stringify(report.probes[name])}（探针自身 ${probeMs}ms）`);
}

console.log(`\n${JSON.stringify(report, null, 2)}`);
if (outPath !== undefined) {
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`\nJSON 已落盘：${outPath}`);
}
