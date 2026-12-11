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

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const importDist = async (relativePath) => {
  const base = REPO_ROOT.replace(/\\/g, '/');
  return import(`file:///${base}/dist/${relativePath}`);
};

/** 三类强关键词意图（类别表见 defaults/tool-exposure.json：files / web / exec）。 */
const INTENTS = {
  files: '帮我读取 src/alpha.ts 文件内容，然后把总结写入 summary.md 文件。',
  web: '抓取 https://example.com 网页正文并给出摘要。',
  exec: '运行 shell 命令列出当前目录的文件数量。',
};
const INTENT_ORDER = ['files', 'web', 'exec'];

/** 解析 CLI（与 compactionFidelity 同型）。 */
class ProbeCli {
  /** 纯静态类：禁止实例化。 */
  constructor() {
    throw new Error('ProbeCli 是纯静态类，禁止实例化');
  }

  /**
   * @param {readonly string[]} argv 参数。
   * @returns {{turns: number, outPath: string | undefined}} 选项。
   */
  static parse(argv) {
    const values = new Map();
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
  toolSignatures = [];

  /**
   * @param {object} request 模型请求。
   * @returns 输出：奇数主请求发起工具调用，偶数主请求产文本。
   */
  async generate(request) {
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
const nopTool = {
  definition: {
    name: 'nop',
    description: '探针空转工具。',
    parameters: { type: 'object', properties: {} },
  },
  handler: async (call) => ({ callId: call.id, ok: true, output: 'ok' }),
};

/** 跑一个多回合场景并从 model 事件读测量面（二轮 P3-3：每场景独立 sessionId——静态
 * 注册表下共用 id 会让切换场景的首请求基准被稳定场景尾请求种子化，场景隔离靠巧合）。 */
const runScenario = async (dist, prompts, workspaceRoot, sessionId, exposure = 'plan') => {
  const savedExposure = process.env['ATTESTKERN_TOOL_EXPOSURE'];
  process.env['ATTESTKERN_TOOL_EXPOSURE'] = exposure;
  try {
    return await runScenarioInner(dist, prompts, workspaceRoot, sessionId);
  } finally {
    if (savedExposure === undefined) delete process.env['ATTESTKERN_TOOL_EXPOSURE'];
    else process.env['ATTESTKERN_TOOL_EXPOSURE'] = savedExposure;
  }
};

const runScenarioInner = async (dist, prompts, workspaceRoot, sessionId) => {
  const model = new ProbeModel();
  const config = dist.ConfigFactory.build({
    workspaceRoot,
    maxSteps: 4,
    model,
    storage: new dist.MemoryStorage(),
    events: new dist.SilentEventPort(),
    approvals: new dist.AutoApproval(),
    sandbox: new dist.PassthroughSandbox(),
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
const summarize = (readings, turns) => {
  const withTools = readings.filter((r) => r.toolsReuse !== null);
  const withMsg = readings.filter((r) => r.msgReuse !== null);
  const avg = (values) =>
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
const main = async () => {
  const options = ProbeCli.parse(process.argv.slice(2));
  const dist = await importDist('index.js');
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
