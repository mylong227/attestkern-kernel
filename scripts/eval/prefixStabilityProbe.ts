#!/usr/bin/env node
/**
 * 前缀稳定性实测探针（M88/M92，2026-11-17）——把本轮新测量面变成**可复现数字**。
 *
 * 回答三个问题（确定性、零模型、零凭据）：
 *  1. **tools 前缀复用率在「意图稳定」与「类别切换」下的实测差**（A1 的量化基线）：
 *     provider 序列化 prompt 中 tools 位于最前——类别切换会改 tools 数组中段 ⇒ provider
 *     前缀从 0 断裂，而消息复用率照样高。本探针用生产装配 + `ATTESTKERN_TOOL_EXPOSURE=plan`
 *     实测两种场景下的 `toolsPrefixReuseRatio` / `prefixReuseRatio`。
 *  2. **读数台账口径的低估因子**（M88 逐步入账的量化依据）：旧口径只记每回合最后一步，
 *     逐步入账记全部请求。对同一会话，Σ(全部请求 promptTokens) / Σ(每回合末步) 即旧口径
 *     的系统性低估倍数。
 *
 * 用法（先 `npm run build`）：
 *   node scripts/eval/prefixStabilityProbe.ts --turns 4 --out .tmp/prefix-stability.json
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ModelRequest } from '../../src/contracts/ports/model/modelRequest.ts';
import type { ModelUsage } from '../../src/contracts/ports/model/modelUsage.ts';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const importDist = async <T>(relativePath: string): Promise<T> => {
  const base = REPO_ROOT.replace(/\\/g, '/');
  return (await import(`file:///${base}/dist/${relativePath}`)) as T;
};

/** 意图类别（与 `defaults/tool-exposure.json` 的类别表同键）。 */
type IntentKind = 'files' | 'web' | 'exec';

/** 三类强关键词意图（类别表见 defaults/tool-exposure.json：files / web / exec）。 */
const INTENTS: Readonly<Record<IntentKind, string>> = {
  files: '帮我读取 src/alpha.ts 文件内容，然后把总结写入 summary.md 文件。',
  web: '抓取 https://example.com 网页正文并给出摘要。',
  exec: '运行 shell 命令列出当前目录的文件数量。',
};
const INTENT_ORDER: readonly IntentKind[] = ['files', 'web', 'exec'];

/** CLI 选项。 */
interface ProbeOptions {
  /** 回合数。 */
  readonly turns: number;
  /** JSON 落盘路径。 */
  readonly outPath: string | undefined;
}

/** 探针模型的输出（文本步或工具步）。 */
type ProbeModelOutput =
  | { readonly text: string; readonly usage: ModelUsage }
  | {
      readonly toolCalls: readonly {
        readonly id: string;
        readonly name: string;
        readonly arguments: Record<string, unknown>;
      }[];
      readonly usage: ModelUsage;
    };

/** 探针侧事件（脚本只读 model 事件的复用率与 usage）。 */
interface ProbeEvent {
  /** 事件类型。 */
  readonly type: string;
  /** 事件载荷。 */
  readonly payload?: {
    readonly context?: {
      readonly toolsPrefixReuseRatio?: number;
      readonly prefixReuseRatio?: number;
    };
    readonly usage?: { readonly promptTokens?: number };
  };
}

/** 一条 model 事件的读数（缺值 = null，不参与均值）。 */
interface ProbeReading {
  /** tools 前缀复用率。 */
  readonly toolsReuse: number | null;
  /** 消息前缀复用率。 */
  readonly msgReuse: number | null;
  /** prompt token。 */
  readonly promptTokens: number | null;
}

/** 一个场景的原始结果。 */
interface ProbeScenarioResult {
  /** model 事件读数。 */
  readonly readings: ProbeReading[];
  /** 最后一回合步数。 */
  readonly lastSteps: number;
  /** 回合数。 */
  readonly turns: number;
  /** 实际收到的工具名签名（去重）。 */
  readonly toolSignatures: string[];
  /** 每次请求收到的工具数。 */
  readonly toolCountsPerRequest: number[];
}

/** 读数聚合结果。 */
interface ProbeSummary {
  /** 请求数。 */
  readonly requests: number;
  /** tools 复用率均值。 */
  readonly toolsReuseAvg: number | null;
  /** 消息复用率均值。 */
  readonly msgReuseAvg: number | null;
  /** 台账口径。 */
  readonly ledger: {
    /** Σ(全部请求 promptTokens)。 */
    readonly sumAllPromptTokens: number;
    /** Σ(每回合末步 promptTokens)。 */
    readonly sumLastStepPromptTokens: number;
    /** 低估倍数（末步为 0 时为 null）。 */
    readonly understatementFactor: number | null;
  };
}

/** `extraTools` 元素的最小结构面（definition + handler）。 */
interface ProbeToolSpec {
  /** 工具定义。 */
  readonly definition: {
    readonly name: string;
    readonly description: string;
    readonly parameters: Record<string, unknown>;
  };
  /** 工具 handler。 */
  handler(call: { readonly id: string }): Promise<{ callId: string; ok: boolean; output: string }>;
}

/** `ConfigFactory.build` 接受的选项面（脚本只填这些字段）。 */
interface ProbeConfigOptions {
  /** 工作区根。 */
  readonly workspaceRoot: string;
  /** 步数上限。 */
  readonly maxSteps: number;
  /** 探针模型。 */
  readonly model: ProbeModel;
  /** 存储端口。 */
  readonly storage: unknown;
  /** 事件端口。 */
  readonly events: unknown;
  /** 审批端口。 */
  readonly approvals: unknown;
  /** 沙箱端口。 */
  readonly sandbox: unknown;
  /** 额外工具。 */
  readonly extraTools: readonly ProbeToolSpec[];
  /** 危险适配器组合的显式风险承认（探针刻意跑最坏形态）。 */
  readonly riskAcknowledgement: string;
}

/** kernel `Agent` 的最小面（探针只跑回合并读事件）。 */
interface ProbeAgent {
  /** 跑一个新会话回合。 */
  runTask(
    prompt: string,
    images?: readonly unknown[],
    files?: readonly unknown[],
    sessionId?: string,
  ): Promise<{ readonly steps?: number }>;
  /** 续跑既有会话。 */
  resume(sessionId: string, prompt: string): Promise<{ readonly steps?: number }>;
  /** 读会话事件。 */
  eventsOf(sessionId: string): Promise<readonly ProbeEvent[]>;
}

/** dist `index.js` 的最小面。 */
interface ProbeDistModule {
  /** 配置装配器。 */
  readonly ConfigFactory: { build(options: ProbeConfigOptions): unknown };
  /** 内存存储。 */
  readonly MemoryStorage: new () => unknown;
  /** 静默事件端口。 */
  readonly SilentEventPort: new () => unknown;
  /** 自动审批。 */
  readonly AutoApproval: new () => unknown;
  /** 直通沙箱。 */
  readonly PassthroughSandbox: new () => unknown;
  /** agent 主体。 */
  readonly Agent: new (runtime: unknown) => ProbeAgent;
  /** 运行时工厂。 */
  readonly Runtime: { createRuntime(config: unknown): Promise<unknown> };
}

/** 解析 CLI（与 compactionFidelity 同型）。 */
class ProbeCli {
  /** 纯静态类：禁止实例化。 */
  constructor() {
    throw new Error('ProbeCli 是纯静态类，禁止实例化');
  }

  /**
   * @param argv 参数。
   * @returns 选项。
   */
  static parse(argv: readonly string[]): ProbeOptions {
    const values = new Map<string, string>();
    for (let i = 0; i < argv.length; i += 1) {
      const token = argv[i];
      if (!token.startsWith('--')) continue;
      const [key, inline] = token.slice(2).split('=', 2);
      if (inline !== undefined) values.set(key, inline);
      else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) {
        values.set(key, argv[i + 1]);
        i += 1;
      }
    }
    const raw = values.get('turns');
    const turns = raw === undefined ? 4 : Number(raw);
    if (!Number.isInteger(turns) || turns < 2) {
      throw new Error('--turns 需要 ≥2 的整数');
    }
    return { turns, outPath: values.get('out') };
  }
}

/** 脚本化探针模型：主循环节拍「工具步 → 文本步」，带确定性 usage；辅助调用直回文本。 */
class ProbeModel {
  /** 模型名（事件归组用）。 */
  name = 'prefix-probe';

  /** 主循环请求计数。 */
  mainCalls = 0;

  /** 每个主请求实际收到的工具名签名（验证暴露计划是否随类别切换）。 */
  toolSignatures: string[] = [];

  /**
   * @param request 模型请求。
   * @returns 输出：奇数主请求发起工具调用，偶数主请求产文本。
   */
  async generate(request: ModelRequest): Promise<ProbeModelOutput> {
    if (request.role !== undefined && request.role !== 'executor') {
      return { text: 'ok', usage: { promptTokens: 100, completionTokens: 10, totalTokens: 110 } };
    }
    this.mainCalls += 1;
    this.toolSignatures.push(request.tools.map((tool) => tool.name).join(','));
    const usage = {
      promptTokens: 1000 + this.mainCalls * 10,
      completionTokens: 50,
      totalTokens: 1050 + this.mainCalls * 10,
    };
    if (this.mainCalls % 2 === 1) {
      return {
        toolCalls: [{ id: `probe-${String(this.mainCalls)}`, name: 'nop', arguments: {} }],
        usage,
      };
    }
    return { text: '本回合完成。', usage };
  }
}

/** 纯进程内 nop 工具（extraTools 形状：definition + handler）。 */
const nopTool: ProbeToolSpec = {
  definition: {
    name: 'nop',
    description: '探针空转工具。',
    parameters: { type: 'object', properties: {} },
  },
  handler: async (call) => ({ callId: call.id, ok: true, output: 'ok' }),
};

/** 跑一个多回合场景并从 model 事件读测量面（二轮 P3-3：每场景独立 sessionId——静态
 * 注册表下共用 id 会让切换场景的首请求基准被稳定场景尾请求种子化，场景隔离靠巧合）。 */
const runScenario = async (
  dist: ProbeDistModule,
  prompts: readonly string[],
  workspaceRoot: string,
  sessionId: string,
  exposure = 'plan',
): Promise<ProbeScenarioResult> => {
  const savedExposure = process.env['ATTESTKERN_TOOL_EXPOSURE'];
  process.env['ATTESTKERN_TOOL_EXPOSURE'] = exposure;
  try {
    return await runScenarioInner(dist, prompts, workspaceRoot, sessionId);
  } finally {
    if (savedExposure === undefined) delete process.env['ATTESTKERN_TOOL_EXPOSURE'];
    else process.env['ATTESTKERN_TOOL_EXPOSURE'] = savedExposure;
  }
};

const runScenarioInner = async (
  dist: ProbeDistModule,
  prompts: readonly string[],
  workspaceRoot: string,
  sessionId: string,
): Promise<ProbeScenarioResult> => {
  const model = new ProbeModel();
  const config = dist.ConfigFactory.build({
    workspaceRoot,
    maxSteps: 4,
    model,
    storage: new dist.MemoryStorage(),
    events: new dist.SilentEventPort(),
    approvals: new dist.AutoApproval(),
    sandbox: new dist.PassthroughSandbox(),
    // 探针刻意测最坏组合（放权审批 × 非隔离沙箱）；组合裁决要求显式承认风险。
    riskAcknowledgement: 'unsafe-adapter-combination',
    extraTools: [nopTool],
  });
  const agent = new dist.Agent(await dist.Runtime.createRuntime(config));
  let lastSteps = 0;
  let turnIndex = 0;
  for (const prompt of prompts) {
    const result =
      turnIndex === 0
        ? await agent.runTask(prompt, undefined, undefined, sessionId)
        : await agent.resume(sessionId, prompt);
    lastSteps = result.steps ?? 0;
    turnIndex += 1;
  }
  const events = await agent.eventsOf(sessionId);
  const modelEvents = events
    .filter((event) => event.type === 'model')
    .map((event) => ({
      toolsReuse: event.payload?.context?.toolsPrefixReuseRatio ?? null,
      msgReuse: event.payload?.context?.prefixReuseRatio ?? null,
      promptTokens: event.payload?.usage?.promptTokens ?? null,
    }));
  return {
    readings: modelEvents,
    lastSteps,
    turns: prompts.length,
    toolSignatures: [...new Set(model.toolSignatures)],
    toolCountsPerRequest: model.toolSignatures.map((sig) => sig.split(',').length),
  };
};

/** 读数聚合：均值 + 逐步入账 Σ vs 每回合末步 Σ。 */
const summarize = (readings: readonly ProbeReading[], turns: number): ProbeSummary => {
  const withTools = readings.filter(
    (r): r is ProbeReading & { readonly toolsReuse: number } => r.toolsReuse !== null,
  );
  const withMsg = readings.filter(
    (r): r is ProbeReading & { readonly msgReuse: number } => r.msgReuse !== null,
  );
  const avg = (values: readonly number[]): number | null =>
    values.length === 0
      ? null
      : Math.round((values.reduce((s, v) => s + v, 0) / values.length) * 10000) / 10000;
  // 末步口径：每回合最后一个 model 事件（简化：读数序列按 turns 均分——本探针每回合步数恒定）。
  const perTurn = Math.floor(readings.length / Math.max(1, turns));
  const lastStepReadings = readings.filter((_r, i) => (i + 1) % Math.max(1, perTurn) === 0);
  const sumAll = readings.reduce((s, r) => s + (r.promptTokens ?? 0), 0);
  const sumLastStep = lastStepReadings.reduce((s, r) => s + (r.promptTokens ?? 0), 0);
  return {
    requests: readings.length,
    toolsReuseAvg: avg(withTools.map((r) => r.toolsReuse)),
    msgReuseAvg: avg(withMsg.map((r) => r.msgReuse)),
    ledger: {
      sumAllPromptTokens: sumAll,
      sumLastStepPromptTokens: sumLastStep,
      understatementFactor: sumLastStep === 0 ? null : Math.round((sumAll / sumLastStep) * 100) / 100,
    },
  };
};

/** 主入口。 */
const main = async (): Promise<void> => {
  const options = ProbeCli.parse(process.argv.slice(2));
  const dist = await importDist<ProbeDistModule>('index.js');
  process.env['ATTESTKERN_REPO_MAP'] = '0';
  process.env['ATTESTKERN_TOOL_EXPOSURE'] = 'plan';
  const workspaceRoot = mkdtempSync(`${tmpdir()}/attestkern-prefix-probe-`);
  try {
    // 场景 1：意图稳定（同类别 files × N 回合）。
    const stable = await runScenario(
      dist,
      Array.from({ length: options.turns }, () => INTENTS.files),
      workspaceRoot,
      'probe-stable',
    );
    // 场景 2：类别切换（files → web → exec → … 循环）；独立 sessionId 隔离基准种子。
    const switching = await runScenario(
      dist,
      Array.from({ length: options.turns }, (_v, i) => INTENTS[INTENT_ORDER[i % INTENT_ORDER.length]]),
      workspaceRoot,
      'probe-switching',
    );
    // 场景 3/4（M93 A/B）：窗口退出形状（files→web→web→web）——第 4 回合的派生窗
   // （最近 ≤3 条 user）不再含 files ⇒ plan 模式收缩集合（第二次断裂）；monotonic
   // 只增不收缩。同一 prompt 序列、唯一一变量是暴露模式。
    const pingpongPrompts = [
      INTENTS.files,
      INTENTS.web,
      INTENTS.web,
      INTENTS.web,
    ];
    const pingpongPlan = await runScenario(dist, pingpongPrompts, workspaceRoot, 'probe-pingpong-plan', 'plan');
    const pingpongMonotonic = await runScenario(
      dist,
      pingpongPrompts,
      workspaceRoot,
      'probe-pingpong-monotonic',
      'monotonic',
    );
    // M93 三轮 P2-3：升序对照（被证伪方案，判据可复现通道）——同 env 走 `ATTESTKERN_TOOL_PLAN_ORDER=asc`。
    const savedOrder = process.env['ATTESTKERN_TOOL_PLAN_ORDER'];
    process.env['ATTESTKERN_TOOL_PLAN_ORDER'] = 'asc';
    let pingpongMonotonicAsc;
    try {
      pingpongMonotonicAsc = await runScenario(
        dist,
        pingpongPrompts,
        workspaceRoot,
        'probe-pingpong-monotonic-asc',
        'monotonic',
      );
    } finally {
      if (savedOrder === undefined) delete process.env['ATTESTKERN_TOOL_PLAN_ORDER'];
      else process.env['ATTESTKERN_TOOL_PLAN_ORDER'] = savedOrder;
    }
    const stableSummary = summarize(stable.readings, stable.turns);
    const switchingSummary = summarize(switching.readings, switching.turns);
    const report = {
      meta: { turns: options.turns, exposure: 'plan', repoMap: '0' },
      stable: { ...stableSummary, readings: stable.readings, toolSignatures: stable.toolSignatures, toolCountsPerRequest: stable.toolCountsPerRequest },
      switching: {
        ...switchingSummary,
        readings: switching.readings,
        toolSignatures: switching.toolSignatures,
        toolCountsPerRequest: switching.toolCountsPerRequest,
      },
      lever: {
        pingpongPlan: { exposure: 'plan', ...summarize(pingpongPlan.readings, pingpongPlan.turns), readings: pingpongPlan.readings, sigs: pingpongPlan.toolSignatures },
        pingpongMonotonic: { exposure: 'monotonic', ...summarize(pingpongMonotonic.readings, pingpongMonotonic.turns), readings: pingpongMonotonic.readings, sigs: pingpongMonotonic.toolSignatures },
        pingpongMonotonicAsc: {
          exposure: 'monotonic + ATTESTKERN_TOOL_PLAN_ORDER=asc',
          ...summarize(pingpongMonotonicAsc.readings, pingpongMonotonicAsc.turns),
          readings: pingpongMonotonicAsc.readings,
          sigs: pingpongMonotonicAsc.toolSignatures,
        },
        note: 'A/B 唯一变量 = 暴露模式。monotonic 预期：签名数收敛、tools 复用率显著高于 plan。',
      },
      a1Evidence: {
        toolsReuseStable: stableSummary.toolsReuseAvg,
        toolsReuseSwitching: switchingSummary.toolsReuseAvg,
        note:
          '稳定场景 tools 复用率应 ≈1（尾部追加收口字节除外）；切换场景 <1 即 A1 断裂的实测证据。' +
          ' toolSignatures 显示实际收到的工具集——若两场景恒同，说明 TaskQueryDeriver 的 ≤3 条' +
          ' user 窗口把跨回合意图并集成一个稳定超集（并集效应：tools 稳定但逐回合相关性裁剪被钝化）。',
      },
    };
    console.log(JSON.stringify(report, null, 2));
    if (options.outPath !== undefined) {
      writeFileSync(options.outPath, JSON.stringify(report, null, 2), 'utf8');
      console.error(`已写出 ${options.outPath}`);
    }
  } finally {
    delete process.env['ATTESTKERN_REPO_MAP'];
    delete process.env['ATTESTKERN_TOOL_EXPOSURE'];
    rmSync(workspaceRoot, { recursive: true, force: true });
  }
};

await main();
