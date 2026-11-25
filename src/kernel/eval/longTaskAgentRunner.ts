import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

import type { AbSummary } from './abMetrics.ts';
import {
  LongTaskFailureBreakdownCounter,
  LongTaskMetrics,
  LongTaskSandbox,
  LongTaskVerify,
  type LongTaskAggregate,
  type LongTaskFailureBreakdown,
  type LongTaskRun,
  type LongTaskSpec,
} from './longTaskCatalog.ts';

/** 一次 agent 运行的输入（隔离仓库绝对路径 + 任务元数据）。 */
export interface LongTaskAgentInput {
  /** 隔离仓库根（agent 只能在这里动手）。 */
  readonly workspaceRoot: string;
  /** 任务提示词。 */
  readonly prompt: string;
  /** 单次运行超时（毫秒，已乘 timeoutScale）。 */
  readonly timeoutMs: number;
  /** 回合 token 预算（任务声明）。 */
  readonly maxTokens: number;
}

/** 一次 agent 运行的输出（调用方适配任意 runner：内核 Agent / 外部 CLI）。 */
export interface LongTaskAgentOutput {
  /** 进程/回合退出码（0 = 正常收尾；超时可为 null）。 */
  readonly exitCode: number | null;
  /** 是否超时中断。 */
  readonly timedOut: boolean;
  /** token 用量（未上报时 0）。 */
  readonly tokens: number;
  /** 墙钟毫秒。 */
  readonly wallMs: number;
  /** transcript 文本（报告用；调用方负责脱敏）。 */
  readonly transcript: string;
  /** 步数（可选）。 */
  readonly steps?: number | undefined;
}

/** agent 运行器函数（注入点：测试用假 runner，生产用内核 Agent）。 */
export type LongTaskAgent = (input: LongTaskAgentInput) => Promise<LongTaskAgentOutput>;

/** 单任务报告。 */
export interface LongTaskAgentTaskReport {
  /** 任务 id。 */
  readonly id: string;
  /** 该任务的结算（pass@1 / pass@k / pass^k / tokens），单次 k 的方差一目了然。 */
  readonly summary: AbSummary;
  /** 该任务的 k 次运行。 */
  readonly runs: readonly LongTaskRun[];
}

/** 整体报告。 */
export interface LongTaskAgentReport {
  /** 逐任务结果。 */
  readonly tasks: readonly LongTaskAgentTaskReport[];
  /** pass@1 / pass@k / pass^k 与 token 口径。 */
  readonly aggregate: LongTaskAggregate;
  /** 失败模式拆解。 */
  readonly breakdown: LongTaskFailureBreakdown;
}

/** runner 选项。 */
export interface LongTaskAgentRunnerOptions {
  /** 任务定义。 */
  readonly specs: readonly LongTaskSpec[];
  /** 任务目录（含 fixtures / verifiers）。 */
  readonly tasksDir: string;
  /** 临时父目录（每次运行一个隔离仓）。 */
  readonly rootDir: string;
  /** agent 运行器。 */
  readonly agent: LongTaskAgent;
  readonly verify?: (
    spec: LongTaskSpec, workspaceRoot: string, verifierPath: string,
  ) => Promise<{ readonly ok: boolean; readonly output: string }>;
  /** 每任务运行次数（缺省 1）。 */
  readonly k?: number;
  /** 超时倍率（缺省 1）。 */
  readonly timeoutScale?: number;
  /** 覆盖任务声明的回合 token 预算（预算敏感性实验用；缺省用 `spec.maxTokens`）。 */
  readonly maxTokensOverride?: number | undefined;
  /** 保留隔离仓（排障用；缺省清理）。 */
  readonly keepSandboxes?: boolean;
  /** 逐次运行回调（进度/日志用）。 */
  readonly onRun?: ((info: { readonly id: string; readonly runIndex: number; readonly ok: boolean }) => void) | undefined;
}

/** transcript 上限（字符）：报告可读即可，避免长输出把进程内存撑爆。 */
const TRANSCRIPT_LIMIT = 100_000;

/**
 * 长任务 **agent 端到端跑批器**（2026-11-15，R9/M77）。
 *
 * 为什么需要：`LongTaskCatalog` 只有定义/沙箱/验收/聚合，缺的是「谁来执行 agent 回合」——
 * 原 `scripts/eval/longTasks.mjs` 因此只能打印命令并 skip（本仓无 omniharness CLI）。
 * 本类把「物化隔离仓 → 跑注入的 agent → 机械验收 → 聚合 pass@1/pass@k + 失败拆解」收成
 * 一条可判据的链路；**不绑定模型/传输**（agent 是注入函数），因此测试可用假 runner 钉住
 * 编排语义，生产可接内核 `Agent` 或任意外部 harness。
 */
export class LongTaskAgentRunner {
  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /**
   * 跑一批任务（每任务 k 次）。
   * @param options 任务、目录、注入 runner 与重复次数。
   * @returns 逐任务结果 + 聚合 + 失败拆解。
   */
  public static async run(options: LongTaskAgentRunnerOptions): Promise<LongTaskAgentReport> {
    const k = Math.max(1, options.k ?? 1);
    const scale = options.timeoutScale ?? 1;
    const fixturesRoot = join(options.tasksDir, 'fixtures');
    const verifiersRoot = join(options.tasksDir, 'verifiers');
    mkdirSync(options.rootDir, { recursive: true });
    const tasks: LongTaskAgentTaskReport[] = [];
    for (const spec of options.specs) {
      const runs: LongTaskRun[] = [];
      for (let index = 0; index < k; index += 1) {
        const run = await LongTaskAgentRunner.runOne({
          spec,
          fixturesRoot,
          verifiersRoot,
          rootDir: options.rootDir,
          agent: options.agent,
          verify: options.verify,
          timeoutScale: scale,
          maxTokensOverride: options.maxTokensOverride,
          keepSandboxes: options.keepSandboxes === true,
        });
        runs.push(run);
        options.onRun?.({ id: spec.id, runIndex: index, ok: run.ok });
      }
      tasks.push({ id: spec.id, summary: LongTaskMetrics.summarizeTask(runs), runs });
    }
    return {
      tasks,
      aggregate: LongTaskMetrics.aggregate(tasks.map((task) => ({ id: task.id, runs: [...task.runs] }))),
      breakdown: LongTaskFailureBreakdownCounter.summarize(tasks),
    };
  }

  /**
   * 单次运行：物化 → 注入验证器 → agent → 验收 → 期望文件 → 清理。
   * @param deps 任务与依赖。
   * @returns 一次运行结果。
   */
  private static async runOne(deps: {
    readonly spec: LongTaskSpec;
    readonly fixturesRoot: string;
    readonly verifiersRoot: string;
    readonly rootDir: string;
    readonly agent: LongTaskAgent;
    readonly verify: LongTaskAgentRunnerOptions['verify'];
    readonly timeoutScale: number;
    readonly maxTokensOverride?: number | undefined;
    readonly keepSandboxes: boolean;
  }): Promise<LongTaskRun> {
    const sandbox = LongTaskSandbox.materialize({
      spec: deps.spec,
      fixturesRoot: deps.fixturesRoot,
      rootDir: deps.rootDir,
      initGit: true,
    });
    const verifier = resolve(deps.verifiersRoot, `${deps.spec.id}.mjs`);
    const started = performance.now();
    let outcome: LongTaskAgentOutput;
    try {
      outcome = await deps.agent({
        workspaceRoot: sandbox.dir,
        prompt: deps.spec.prompt,
        timeoutMs: Math.max(1, Math.round(deps.spec.timeoutMs * deps.timeoutScale)),
        maxTokens: deps.maxTokensOverride ?? deps.spec.maxTokens,
      });
    } catch (error) {
      outcome = {
        exitCode: 1,
        timedOut: false,
        tokens: 0,
        wallMs: Math.round(performance.now() - started),
        transcript: `agent error: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    const runVerifier = deps.verify ?? LongTaskVerify.run;
    const verify = await runVerifier(deps.spec, sandbox.dir, verifier).catch((error: unknown) => ({
      command: deps.spec.verifyCommand,
      ok: false,
      exitCode: -1,
      output: `verify error: ${error instanceof Error ? error.message : String(error)}`,
    }));
    const missingFiles = deps.spec.expectedFiles.filter((file) => !existsSync(join(sandbox.dir, file)));
    const run: LongTaskRun = {
      // 任务成功 = **机械验收通过且声明产物在位**。退出码/预算截断属于成本与限制信号：
      // 2026-11-15 实测 batch-rename 第 2 次运行已通过 verify、产物齐全，却因 token 预算
      // 截断（exitCode=1）被记 FAIL——把「花超了」误判成「没做成」。两者分开记，
      // 失败拆解里的 nonzeroExit 仍保留预算/异常信号。
      ok: !outcome.timedOut && verify.ok && missingFiles.length === 0,
      tokens: outcome.tokens,
      wallMs: outcome.wallMs,
      steps: outcome.steps,
      exitCode: outcome.exitCode,
      timedOut: outcome.timedOut,
      verifyOk: verify.ok,
      missingFiles,
      transcript: `${outcome.transcript}\n\n[verify ${deps.spec.verifyCommand}]\n${verify.output}`.slice(
        -TRANSCRIPT_LIMIT,
      ),
    };
    if (!deps.keepSandboxes) {
      rmSync(sandbox.dir, { recursive: true, force: true });
    }
    return run;
  }
}
