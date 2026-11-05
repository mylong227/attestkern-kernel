#!/usr/bin/env node
/**
 * 仓内性能/内存基准（M8 调研层）：内核自身效率与内存的可复现量化。
 *
 * 背景：`docs/AUDIT-2026-11.md` 指出历史性能结论全部引用仓外已删除的 evals/reports 目录，
 * 不可复现。本脚本是测量层的最小闭环——同一组探针在优化前后跑出可 diff 的数字，
 * 调研结论与优化验收都以它为准（判据见 docs/RESEARCH-2026-11.md）。
 *
 * 运行：`npm run bench`（= build + `node --expose-gc scripts/bench/run.mjs`）。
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

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** fail-closed：dist 缺失时给出可执行的修正动作，而不是深栈 SyntaxError。 */
async function importDist(relPath) {
  const url = new URL(`file:///${repoRoot.replace(/\\/g, '/')}/dist/${relPath}`);
  try {
    return await import(url.href);
  } catch (error) {
    throw new Error(
      `基准脚本无法加载 dist/${relPath}（${error.code ?? error.message}）。先执行 npm run build。`,
    );
  }
}

if (typeof global.gc !== 'function') {
  console.error('内存探针需要 --expose-gc：用 npm run bench 运行（已带该参数）。');
  process.exit(1);
}

const { AppendOnlyEventLog } = await importDist('kernel/core/appendOnlyEventLog.js');
const { eventFactory } = await importDist('kernel/core/eventFactory.js');
const { ContextCompactor } = await importDist('kernel/context/contextCompactor.js');
const {
  Agent,
  AutoApproval,
  ConfigFactory,
  MemoryStorage,
  PassthroughSandbox,
  Runtime,
  SilentEventPort,
} = await importDist('index.js');

// ---------------------------------------------------------------------------
// 确定性负载：线性同余伪随机（LCG），种子固定 ⇒ 文本内容逐次运行完全一致。
// ---------------------------------------------------------------------------

/** 固定种子的确定性字节流生成器（16 字节/次，字母表 a-z0-9）。 */
function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s;
  };
}

/** 生成约 `chars` 个字符的确定性伪随机文本（词状，非乱码，避免被当噪声裁剪）。 */
function fill(chars, rng) {
  const words = [];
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

/** 脚本化模型：前 K-1 步各返回一次 `bench_echo` 工具调用（入参逐次变化，避开 LoopGuard 重复判），第 K 步返回最终文本。 */
function scriptedModel(steps, rng) {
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
const benchEchoTool = {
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
    const n = typeof call.arguments?.n === 'number' ? call.arguments.n : 0;
    const rng = makeRng(0xbeef + n);
    return {
      callId: call.id,
      ok: true,
      output: `echo#${n} ${fill(RESULT_CHARS, rng)}`,
    };
  },
};

/** e2e 会话配置：小窗口（8192）逼出压缩路径——指纹/游标/投影复用只在长会话+压缩下高频运转。 */
function e2eConfig(events) {
  return ConfigFactory.build({
    workspaceRoot: repoRoot,
    maxSteps: E2E_STEPS + 10,
    model: scriptedModel(E2E_STEPS, makeRng(42)),
    storage: new MemoryStorage(),
    events,
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    extraTools: [benchEchoTool],
  });
}

/**
 * 在受控 env 下运行一个 e2e 会话并返回耗时。
 *
 * 归因矩阵的原理：内核的三个重子系统各有公开旋钮（运维口径，非测试后门）——
 * `OMNI_REPO_MAP=0` 关 repo-map、`OMNI_TOOL_EXPOSURE=off` 关工具暴露规划、
 * `OMNI_CONTEXT_WINDOW` 调大后压缩不再触发。逐项关闭后的耗时差即该子系统的每步贡献。
 * @param overrides env 覆盖（键值为 null 时删除该变量）。
 * @returns 总耗时与步数。
 */
async function runE2eSession(overrides) {
  const saved = new Map();
  for (const [key, value] of Object.entries(overrides)) {
    saved.set(key, process.env[key]);
    if (value === null) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    const t0 = performance.now();
    const config = e2eConfig(new SilentEventPort());
    const agent = new Agent(Runtime.createRuntime(config));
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

function probeEventLogAll() {
  const log = new AppendOnlyEventLog();
  const rng = makeRng(7);
  for (let i = 0; i < 2000; i++) {
    log.appendUser('bench', fill(80, rng));
    log.appendToolCall('bench', `c${i}`, 'bench_echo', { n: i, text: fill(ARG_CHARS, rng) });
    log.appendToolResult('bench', `c${i}`, true, `echo#${i} ${fill(RESULT_CHARS, rng)}`);
  }
  const eventCount = log.size();
  // 预热 20 次（JIT），正式测 100 次——稳态成本，即每步 allEvents() 消费的真实开销。
  for (let i = 0; i < 20; i++) log.all();
  const iterations = 100;
  const t0 = performance.now();
  let copied = 0;
  for (let i = 0; i < iterations; i++) copied += log.all().length;
  const ms = performance.now() - t0;
  return {
    eventCount,
    iterations,
    msPerCall: +(ms / iterations).toFixed(4),
    eventsCopiedPerSec: Math.round((copied / ms) * 1000),
  };
}

// ---------------------------------------------------------------------------
// 探针 2（micro）：headFingerprint 稳态成本 —— P1-2（查缓存前的 toolCalls 重序列化）。
// ---------------------------------------------------------------------------

function probeHeadFingerprint() {
  const rng = makeRng(11);
  const messages = [];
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
  for (let i = 0; i < 5; i++) ContextCompactor.headFingerprint(messages);
  const rounds = 100;
  const t0 = performance.now();
  for (let i = 0; i < rounds; i++) ContextCompactor.headFingerprint(messages);
  const ms = performance.now() - t0;
  return { messageCount: messages.length, rounds, msPerRound: +(ms / rounds).toFixed(4) };
}

// ---------------------------------------------------------------------------
// 探针 3（micro）：工具 schema 每步双序列化 —— P1-3（exposeByRelevance + boundBySchemaBudget）。
// ---------------------------------------------------------------------------

function probeSchemaStringify() {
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
  const schemaOf = (tool) => JSON.stringify(tool.parameters ?? {});
  for (let i = 0; i < 10; i++) for (const tool of tools) schemaOf(tool);
  const rounds = 200;
  const t0 = performance.now();
  for (let i = 0; i < rounds; i++) {
    // 每步两处序列化（toolTexts 构建 + schema 预算兜底）——修复后应命中 WeakMap 缓存。
    for (const tool of tools) schemaOf(tool);
    for (const tool of tools) schemaOf(tool);
  }
  const ms = performance.now() - t0;
  return { toolCount: tools.length, rounds, msPerRound: +(ms / rounds).toFixed(4) };
}

// ---------------------------------------------------------------------------
// 探针 4（e2e）：150 步完整会话的每步管线耗时 + 子系统归因矩阵
// （SilentEventPort，零观测噪声，不掺 GC；逐项关闭重子系统看耗时差）。
// ---------------------------------------------------------------------------

async function probeE2ePerStep() {
  const variants = {
    // 全开基线：小窗口让压缩在会话中段启动。
    full: { OMNI_CONTEXT_WINDOW: '8192' },
    // 关 repo-map：差值 = 每步查询派生 + 语料检索的成本。
    noRepoMap: { OMNI_CONTEXT_WINDOW: '8192', OMNI_REPO_MAP: '0' },
    // 关工具暴露规划（BM25 检索 + schema 预算）：差值 = 每步工具集规划的成本。
    noPlan: { OMNI_CONTEXT_WINDOW: '8192', OMNI_TOOL_EXPOSURE: 'off' },
    // 默认大窗口（压缩不触发）：差值 = 压缩 + 指纹 + 前缀复用的成本。
    noCompaction: { OMNI_CONTEXT_WINDOW: null },
  };
  // CorpusIndexCache 是模块级单例（TTL 10min）：第一个会话付一次全仓冷索引，
  // 之后全部热缓存。每个变体跑两轮、报 cold/warm——冷启动与稳态每步各自可比，
  // 变体间 warm 差值才是该子系统的真实每步贡献。
  const variantsOut = {};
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

async function probeE2eRetention() {
  global.gc();
  const baselineHeapMb = +(process.memoryUsage().heapUsed / 1048576).toFixed(2);
  const samples = [];
  let count = 0;
  let transcriptBytes = 0;
  const samplingPort = {
    name: 'bench-sampling',
    emit(event) {
      count += 1;
      // 转录体积：端口看到的事件与事件日志所存是同一批对象，累计 JSON 尺寸即转录总量
      // （retention 探针不计时，这里的序列化成本不影响其他探针的数字）。
      transcriptBytes += JSON.stringify(event).length;
      if (count % 100 === 0) {
        global.gc();
        samples.push({ events: count, heapMb: +(process.memoryUsage().heapUsed / 1048576).toFixed(2) });
      }
    },
  };
  process.env.OMNI_CONTEXT_WINDOW = '8192';
  let result;
  try {
    const config = e2eConfig(samplingPort);
    const agent = new Agent(Runtime.createRuntime(config));
    result = await agent.runTask('基准任务：反复调用回声工具，最后给一句总结');
  } finally {
    delete process.env.OMNI_CONTEXT_WINDOW;
  }
  global.gc();
  const finalHeapMb = +(process.memoryUsage().heapUsed / 1048576).toFixed(2);
  return {
    baselineHeapMb,
    samples,
    finalHeapMb,
    retainedGrowthMb: +(finalHeapMb - baselineHeapMb).toFixed(2),
    transcriptMb: +(transcriptBytes / 1048576).toFixed(2),
    retainedOverTranscript: +(finalHeapMb - baselineHeapMb) / (transcriptBytes / 1048576),
    steps: result.steps ?? null,
  };
}

// ---------------------------------------------------------------------------
// 运行器：跑全部探针 → 表格 + JSON（--out 落盘）。
// ---------------------------------------------------------------------------

function parseOut(argv) {
  const i = argv.indexOf('--out');
  return i >= 0 && argv[i + 1] ? resolve(process.cwd(), argv[i + 1]) : undefined;
}

const outPath = parseOut(process.argv);
const report = {
  meta: {
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    date: new Date().toISOString(),
    contextWindowEnv: process.env.OMNI_CONTEXT_WINDOW ?? null,
  },
  probes: {},
};

const probes = [
  ['eventLogAll', probeEventLogAll],
  ['headFingerprint', probeHeadFingerprint],
  ['schemaStringify', probeSchemaStringify],
  ['e2ePerStep', probeE2ePerStep],
  ['e2eRetention', probeE2eRetention],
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
