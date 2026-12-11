#!/usr/bin/env node
/**
 * 长任务 **agent 端到端跑分**入口（R9/M77，2026-11-15）。
 *
 * 与 `scripts/eval/longTasks.ts` 的分工：
 *  - `longTasks.ts`：只做计划/自检/命令打印（无执行器，skip 交给应用仓 CLI）；
 *  - 本文件：**在本仓内**把隔离 fixture 跑成一次真实 agent 回合（注入模型），
 *    再用任务自带的 `verifyCommand` + expectedFiles 机械验收，输出 pass@1/pass@k
 *    与失败模式拆解。不 mock 冒充跑分：真实档缺凭据即 fail-closed。
 *
 * 用法（先 `npm run build`）：
 *   node scripts/eval/longTasksRun.ts --provider deepseek --only api-shim --k 1 \
 *     --out .tmp/long-task-baseline.json
 *   通用：--tasks <dir> --only <id,id> --k <n> --model <name> --base-url <url>
 *         --api-key-env <ENV> --model-config <json> --max-steps <n> --timeout-scale <x> --keep-sandboxes --json
 *
 * 环境变量：真实档需要 provider 对应的 API key（缺 → 退出码 2，问题码 MODEL_API_KEY_MISSING）。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { LongTaskContainerSandbox } from './lib/LongTaskContainerSandbox.ts';
import { LongTaskContainerVerifier } from './lib/LongTaskContainerVerifier.ts';
import { UsageCacheHit } from './lib/UsageCacheHit.ts';
import { TOOL_NAMES } from '../../src/contracts/ports/tool/toolNames.ts';
import { ModelPortFactory, ModelSpecError } from '../lib/modelPortFactory.ts';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const EVAL_TOOLS: ReadonlySet<string> = new Set([
  TOOL_NAMES.readFile, TOOL_NAMES.listDir, TOOL_NAMES.glob, TOOL_NAMES.grep,
  TOOL_NAMES.writeFile, TOOL_NAMES.edit, TOOL_NAMES.applyPatch, TOOL_NAMES.shell,
  TOOL_NAMES.todoRead, TOOL_NAMES.todoWrite, TOOL_NAMES.planRead, TOOL_NAMES.planWrite,
  TOOL_NAMES.toolSearch,
]);

/** 动态加载 dist 产物（脚本在 `npm run build` 之后执行）。 */
const importDist = async (relativePath) => {
  const base = REPO_ROOT.replace(/\\/g, '/');
  const url = new URL(`file:///${base}/dist/${relativePath}`);
  try {
    return await import(url.href);
  } catch (error) {
    throw new Error(`无法加载 dist/${relativePath}（${error.code ?? error.message}）。先执行 npm run build。`);
  }
};

/** CLI 解析。 */
export class LongTaskRunCli {
  /** 纯静态类：禁止实例化。 */
  constructor() {
    throw new Error('LongTaskRunCli 是纯静态类，禁止实例化');
  }

  /**
   * @param {readonly string[]} argv 参数（不含 node 与脚本路径）。
   * @returns {object} 解析结果。
   */
  static parseArgs(argv) {
    const values = new Map();
    for (let i = 0; i < argv.length; i += 1) {
      const token = argv[i];
      if (!token.startsWith('--')) continue;
      const [key, inline] = token.slice(2).split('=', 2);
      if (inline !== undefined) {
        values.set(key, inline);
        continue;
      }
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        values.set(key, next);
        i += 1;
      } else {
        values.set(key, 'true');
      }
    }
    const positiveInt = (key, fallback) => {
      const raw = values.get(key);
      if (raw === undefined) return fallback;
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        throw new ModelSpecError('EVAL_ARGUMENT_INVALID', `--${key} 需要正整数，读到「${raw}」`);
      }
      return parsed;
    };
    return {
      help: values.has('help'),
      provider: values.get('provider') ?? 'mock',
      configPath: values.has('model-config') ? resolve(values.get('model-config')) : undefined,
      tasksDir: resolve(values.get('tasks') ?? join(REPO_ROOT, 'scripts', 'eval', 'long-tasks')),
      only: (values.get('only') ?? '').split(',').map((id) => id.trim()).filter(Boolean),
      k: positiveInt('k', 1),
      model: values.get('model'),
      baseUrl: values.get('base-url'),
      apiKeyEnv: values.get('api-key-env'),
      maxSteps: positiveInt('max-steps', 40),
      budget: values.has('budget')
        ? positiveInt('budget', 0)
        : values.has('pilot')
          ? 200_000
          : undefined,
      pilot: values.has('pilot'),
      timeoutScale: Number(values.get('timeout-scale') ?? '1'),
      keepSandboxes: values.has('keep-sandboxes'),
      json: values.has('json'),
      outPath: values.has('out') ? resolve(values.get('out')) : undefined,
    };
  }

  /**
   * 跑一批。
   * @param {readonly string[]} argv 参数。
   * @returns {Promise<number>} 退出码。
   */
  static async main(argv) {
    let args;
    try {
      args = LongTaskRunCli.parseArgs(argv);
    } catch (error) {
      console.error(`[long-tasks] 参数解析失败：${error instanceof Error ? error.message : String(error)}`);
      return 2;
    }
    if (args.help) {
      LongTaskRunCli.printHelp();
      return 0;
    }
    if (!Number.isFinite(args.timeoutScale) || args.timeoutScale <= 0) {
      console.error('[long-tasks] --timeout-scale 需要正数');
      return 2;
    }
    process.env.ATTESTKERN_LONG_HORIZON = '0'; // 单回合短任务：跨回合状态件不参与评测（实测占 20-30% 预算）。
    const kernel = await importDist('index.js');
    const { LongTaskCatalog } = await importDist('kernel/eval/longTaskCatalog.js');
    const { LongTaskAgentRunner } = await importDist('kernel/eval/longTaskAgentRunner.js');
    const fragments = (await importDist('kernel/config/defaultPromptFragments.js')).DefaultPromptFragments.environmentFragment();
    const { BudgetPolicy } = await import('../eval/lib/budgetPolicy.ts');
    const { LongTaskMetrics } = await importDist('kernel/eval/longTaskCatalog/longTaskMetrics.js');
    const { TimeHorizonMeter, ReliabilityReports } = await importDist('eval.js');
    let specs;
    try {
      specs = LongTaskCatalog.filter(LongTaskCatalog.load(args.tasksDir), args.only);
    } catch (error) {
      console.error(`[long-tasks] 任务目录不可用：${error instanceof Error ? error.message : String(error)}`);
      return 2;
    }

    let spec;
    try {
      spec = await ModelPortFactory.resolve({
        provider: args.provider,
        ...(args.configPath !== undefined ? { configPath: args.configPath } : {}),
        ...(args.model !== undefined ? { model: args.model } : {}),
        ...(args.baseUrl !== undefined ? { baseUrl: args.baseUrl } : {}),
        ...(args.apiKeyEnv !== undefined ? { apiKeyEnv: args.apiKeyEnv } : {}),
      });
    } catch (error) {
      if (error instanceof ModelSpecError) {
        console.error(`[long-tasks] ${error.code}：${error.message}`);
        return 2;
      }
      console.error(`[long-tasks] 模型配置失败：${error instanceof Error ? error.message : String(error)}`);
      return 2;
    }
    const model = spec.kind === 'mock' ? null : await ModelPortFactory.createPort(spec);
    if (model === null) {
      console.error('[long-tasks] 本入口不做 mock 跑分：请用 --provider <id> 提供真实模型（缺凭据 fail-closed）');
      return 2;
    }
    if (process.platform !== 'linux' ||
        !LongTaskContainerSandbox.create(REPO_ROOT).available()) {
      console.error('[long-tasks] 真实模型评测需要 Linux 和可用的 Docker/Podman 隔离');
      return 2;
    }
    const rootDir = mkdtempSync(join(tmpdir(), 'attestkern-long-task-run-'));
    const started = performance.now();
    try {
      const report = await LongTaskAgentRunner.run({
        specs,
        tasksDir: args.tasksDir,
        rootDir,
        k: args.k,
        timeoutScale: args.timeoutScale,
        ...(args.budget !== undefined ? { maxTokensOverride: args.budget } : {}),
        keepSandboxes: args.keepSandboxes,
        agent: LongTaskRunCli.agentRunner(kernel, model, args.maxSteps, fragments),
        verify: LongTaskContainerVerifier.run,
        onRun: (info) => {
          console.error(`[long-tasks] ${info.id} run${info.runIndex + 1}: ${info.ok ? 'PASS' : 'FAIL'}`);
        },
      });
      // R11/B1：仅在 --pilot 时给预算建议。样本只收「未被预算截断」的成功运行
      // （exitCode === 0）——被 maxTokens 截断但验收通过的 token 是删失值，会把 p95 低估。
      const specById = new Map<string, { id: string; maxTokens?: number }>(specs.map((item) => [item.id, item]));
      const budgetSuggestions = args.pilot
        ? Object.fromEntries(
            report.tasks.map((task) => [
              task.id,
              BudgetPolicy.recommend(
                task.runs
                  .filter((run) => run.ok && run.exitCode === 0)
                  .map((run) => run.tokens),
              ) ?? null,
            ]),
          )
        : undefined;
      const receipt = {
        schema: 'attestkern-long-task-run/v1',
        meta: {
          generatedAt: new Date().toISOString(),
          provider: spec.provider,
          model: spec.model,
          baseUrl: spec.baseUrl,
          tasks: specs.length,
          k: args.k,
          maxSteps: args.maxSteps,
          timeoutScale: args.timeoutScale,
          budgetOverride: args.budget ?? null,
          pilot: args.pilot,
          wallMs: Math.round(performance.now() - started),
          node: process.version,
          platform: process.platform,
        },
        aggregate: report.aggregate,
        reliability: ReliabilityReports.build({
          runs: report.tasks.flatMap((task) => task.runs),
          timeHorizon: TimeHorizonMeter.measure(report.tasks.flatMap((task) => task.runs.map((run) => ({ spec: specById.get(task.id), success: run.ok })))),
        }),
        budget: LongTaskMetrics.budgetSummary(report.tasks.map((task) => ({
          maxTokens: args.budget ?? specById.get(task.id)?.maxTokens ?? 0, runs: task.runs,
        }))),
        tiers: report.tiers,
        breakdown: report.breakdown,
        ...(budgetSuggestions !== undefined ? { budgetSuggestions } : {}),
        tasks: report.tasks.map((task) => ({
          id: task.id,
          effectiveMaxTokens: args.budget ?? specById.get(task.id)?.maxTokens ?? null,
          summary: task.summary,
          runs: task.runs.map((run) => ({
            ok: run.ok,
            steps: run.steps ?? null,
            tokens: run.tokens,
            usage: run.usage,
            wallMs: run.wallMs,
            exitCode: run.exitCode,
            timedOut: run.timedOut,
            verifyOk: run.verifyOk,
            verifyDiagnostic: run.transcript.includes('\n\n[verify ')
              ? run.transcript.slice(run.transcript.lastIndexOf('\n\n[verify ') + 2)
              : undefined,
            missingFiles: run.missingFiles,
            completedOverBudget: run.ok && run.tokens > (args.budget ?? specById.get(task.id)?.maxTokens ?? Infinity),
            terminationReason: run.timedOut ? 'timeout' : run.exitCode === 0 ? 'completed' : 'agent-stopped',
            // P3 可观测性：回合级结构化停止原因（内核 stopReason 直接透传，回执自解释）。
            stopReason: run.stopReason,
          })),
        })),
      };
      if (args.json) {
        console.log(JSON.stringify(receipt, null, 2));
      } else {
        LongTaskRunCli.print(receipt);
      }
      if (args.outPath !== undefined) {
        mkdirSync(dirname(args.outPath), { recursive: true });
        writeFileSync(args.outPath, `${JSON.stringify(receipt, null, 2)}\n`);
        console.log(`\nJSON 已落盘：${args.outPath}`);
      }
      return report.aggregate.runs === 0 || report.aggregate.successes !== report.aggregate.runs ? 1 : 0;
    } finally {
      if (!args.keepSandboxes) rmSync(rootDir, { recursive: true, force: true });
    }
  }

  /**
   * 把内核 Agent 适配成 runner 注入函数。
   * @param {object} kernel 公开入口模块（Agent / Runtime / 适配器族）。
   * @param {object} model 真实 ModelPort。
   * @param {number} maxSteps 回合步数上限。
   * @param {readonly string[]} fragments 系统提示片段（与产品组合根同源）。
   * @returns {import('../../dist/kernel/eval/longTaskAgentRunner.js').LongTaskAgent} runner。
   */
  static agentRunner(kernel, model, maxSteps, fragments) {
    return async (input) => {
      const usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
      const record = (output) => {
        // 逐项累加；缓存命中只在端点回传时计入（缺值保持未知，不记成 0 命中）。
        for (const key of ['promptTokens', 'completionTokens', 'totalTokens', 'cachedPromptTokens']) {
          const part = output.usage?.[key];
          if (part !== undefined && Number.isFinite(part) && part >= 0) usage[key] = (usage[key] ?? 0) + part;
        }
        return output;
      };
      const measure = async (execute) => {
        try { return record(await execute()); }
        catch (error) {
          if (error instanceof kernel.ModelCallError) record({ usage: error.usage });
          throw error;
        }
      };
      // Measure at the shared model boundary, including finalization and auxiliary calls.
      const metered = {
        name: model.name,
        generate: async (request) => measure(() => model.generate(request)),
        ...(model.stream === undefined ? {} : {
          stream: async (request, callbacks) => measure(() => model.stream(request, callbacks)),
        }),
      };
      const config = kernel.ConfigFactory.build({
        workspaceRoot: input.workspaceRoot,
        maxSteps,
        // 任务声明的回合 token 预算必须真正生效（缺省时不传会烧到 204K）。
        turnTokenBudget: input.maxTokens,
        fragments,
        model: metered,
        storage: new kernel.MemoryStorage(),
        events: new kernel.SilentEventPort(),
        approvals: {
          name: 'evaluation',
          decide: async (request) => EVAL_TOOLS.has(request.toolName) &&
            request.args?.['background'] !== true && request.args?.['tty'] !== true ? 'allow' : 'deny',
        },
        sandbox: LongTaskContainerSandbox.create(input.workspaceRoot),
        selfVerify: { enabled: false },
        memoryConsolidate: false,
      });
      for (const tool of config.tools.list()) {
        if (!EVAL_TOOLS.has(tool.name) && !config.tools.unregister?.(tool.name)) {
          throw new Error(`无法关闭评测工具 ${tool.name}`);
        }
      }
      const agent = new kernel.Agent(await kernel.Runtime.createRuntime(config));
      const started = performance.now();
      const task = agent
        .runTask(input.prompt)
        .then((result) => ({ kind: 'result', result }))
        .catch((error) => ({ kind: 'error', error }));
      let timeout;
      const outcome = await Promise.race([
        task,
        new Promise((resolve) => { timeout = setTimeout(() => resolve({ kind: 'timeout' }), input.timeoutMs); }),
      ]).finally(() => clearTimeout(timeout));
      if (outcome.kind === 'timeout') {
        // 先取消再等它收尾（给 3s 退场窗口），避免验收命令与仍在写的回合竞态。
        agent.cancelCurrentRun('timeout');
        await Promise.race([
          task,
          new Promise((resolve) => setTimeout(resolve, 3_000)),
        ]);
        return {
          exitCode: null,
          timedOut: true,
          tokens: usage.totalTokens,
          usage,
          wallMs: Math.round(performance.now() - started),
          transcript: 'timeout',
        };
      }
      if (outcome.kind === 'error') {
        return {
          exitCode: 1,
          timedOut: false,
          tokens: usage.totalTokens,
          usage,
          wallMs: Math.round(performance.now() - started),
          transcript: String(outcome.error),
        };
      }
      const result = outcome.result;
      const failed = result.truncated === true || result.aborted === true;
      return {
        exitCode: failed ? 1 : 0,
        timedOut: false,
        tokens: Math.max(usage.totalTokens, result.usageTokens ?? 0),
        usage,
        wallMs: Math.round(performance.now() - started),
        steps: result.steps,
        // P3 可观测性：内核结构化停止原因透传（回执 stopReason 字段自解释）。
        ...(result.stopReason !== undefined ? { stopReason: result.stopReason } : {}),
        transcript: [
          `verificationState=${String(result.verificationState ?? 'n/a')}`,
          `truncated=${String(result.truncated === true)} aborted=${String(result.aborted === true)}`,
          // P3 可观测性：结构化停止原因入 transcript（归因 agent-stopped 不再靠解析系统文本）。
          `stopReason=${String(result.stopReason ?? 'unreported')}`,
          result.finalText ?? '',
        ].join('\n'),
      };
    };
  }

  /**
   * 打印对照摘要。
   * @param {object} receipt 报告。
   * @returns {void}
   */
  static print(receipt) {
    console.log(`\n长任务 agent 跑分（${receipt.meta.provider}/${receipt.meta.model}）\n`);
    console.log('| 任务 | 结果 | 步数 | token | 缓存命中 | 墙钟 | verify | 缺失文件 |');
    console.log('| ---- | ---- | ---- | ----- | -------- | ---- | ------ | -------- |');
    for (const task of receipt.tasks) {
      for (const [index, run] of task.runs.entries()) {
        console.log(
          `| ${task.id}#${String(index + 1)} | ${run.ok ? 'PASS' : 'FAIL'} | ${String(run.steps ?? '-')} | ` +
            `${String(run.tokens)} | ${UsageCacheHit.of([run.usage])} | ${String(run.wallMs)}ms | ${run.verifyOk ? 'ok' : 'fail'} | ` +
            `${run.missingFiles.length === 0 ? '-' : run.missingFiles.join(',')} |`,
        );
      }
    }
    const a = receipt.aggregate;
    const b = receipt.breakdown;
    console.log(
      `\npass@1=${a.passAt1.toFixed(3)}  pass@k=${a.passAtK ? 'yes' : 'no'}  pass^k=${a.passAllK ? 'yes' : 'no'}  ` +
        `tokens=${String(a.tokens)}  tokens/solved=${a.tokensPerSolved === null ? '-' : String(a.tokensPerSolved)}  ` +
        `cacheHit=${UsageCacheHit.of(receipt.tasks.flatMap((task) => task.runs.map((run) => run.usage)))}`,
    );
    // 难度分档（R5 证据链）：区分度判据 = L2/L3 档 pass@1 < 1.0。
    const tiers = receipt.tiers ?? {};
    const tierRows = (['L1', 'L2', 'L3'] as const).filter((tier) => tiers[tier] !== undefined);
    if (tierRows.length > 0) {
      console.log('\n难度分档（tier → tasks / runs / pass@1 / tokens）:');
      for (const tier of tierRows) {
        const tierAggregate = tiers[tier];
        if (tierAggregate === undefined) continue;
        console.log(
          `- ${tier}: ${String(tierAggregate.tasks)} / ${String(tierAggregate.runs)} / ` +
            `${tierAggregate.passAt1.toFixed(3)} / ${String(tierAggregate.tokens)}`,
        );
      }
    }
    console.log(
      `失败拆解：failed=${String(b.failed)}  timeout=${String(b.timedOut)}  verifyFail=${String(b.verifyFailed)}  ` +
        `missingFiles=${String(b.missingFiles)}  nonzeroExit=${String(b.nonzeroExit)}`,
    );
    const suggestions = (receipt as { budgetSuggestions?: Record<string, { p95: number; budget: number; samples: number } | null> }).budgetSuggestions ?? {};
    if (receipt.meta.pilot && Object.keys(suggestions).length > 0) {
      console.log('\n预算建议（成功运行 p95 × 1.2，向上取整 10K）：');
      for (const [id, suggestion] of Object.entries(suggestions)) {
        console.log(
          suggestion === null
            ? `- ${id}: 无成功样本（保持原值）`
            : `- ${id}: p95=${String(suggestion.p95)} → 建议 maxTokens=${String(suggestion.budget)}（${String(suggestion.samples)} 样本）`,
        );
      }
    }
  }

  /** 打印用法。 */
  static printHelp() {
    console.log(`长任务 agent 端到端跑分（R9/M77）

用法：
  node scripts/eval/longTasksRun.ts --provider <deepseek|openai|anthropic|ollama> [选项]

选项：
  --tasks <dir>         任务目录（缺省 scripts/eval/long-tasks）
  --only <id,id>        只跑指定任务
  --k <n>               每任务运行次数（缺省 1）
  --model <name>        覆盖模型名
  --base-url <url>      覆盖端点
  --api-key-env <ENV>   覆盖凭据环境变量名
  --max-steps <n>       回合步数上限（缺省 40）
  --budget <n>          覆盖任务声明的回合 token 预算（预算敏感性实验）
  --pilot               高预算（200K）跑批并输出每任务 p95 预算建议
  --timeout-scale <x>   超时倍率（缺省 1）
  --keep-sandboxes      保留隔离仓（排障）
  --json                输出机读 JSON
  --out <path>          JSON 落盘
  --help                显示本帮助

真实档缺凭据即退出码 2（MODEL_API_KEY_MISSING），绝不回退 mock。
`);
  }
}

// 显式退出：内核可能登记长生命周期句柄；评测脚本跑完即退，不让进程挂住父进程。
if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(await LongTaskRunCli.main(process.argv.slice(2)));
}
