import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';

import { LongTaskFailureBreakdownCounter } from './longTaskCatalog/longTaskFailureBreakdownCounter.ts';
import { LongTaskMetrics } from './longTaskCatalog/longTaskMetrics.ts';
import { LongTaskSandbox } from './longTaskCatalog/longTaskSandbox.ts';
import { LongTaskVerify } from './longTaskCatalog/longTaskVerify.ts';
import type { LongTaskAggregate } from './longTaskCatalog/longTaskAggregate.ts';
import type { LongTaskRun } from './longTaskCatalog/longTaskRun.ts';
import type { LongTaskSpec } from './longTaskCatalog/longTaskSpec.ts';
import { ErrorMessage } from '../../foundation/errorMessage.ts';
export type { LongTaskAgent } from "./longTaskAgentRunner/longTaskAgent.ts";
export type { LongTaskAgentInput } from "./longTaskAgentRunner/longTaskAgentInput.ts";
export type { LongTaskAgentOutput } from "./longTaskAgentRunner/longTaskAgentOutput.ts";
export type { LongTaskAgentReport } from "./longTaskAgentRunner/longTaskAgentReport.ts";
export type { LongTaskAgentRunnerOptions } from "./longTaskAgentRunner/longTaskAgentRunnerOptions.ts";
export type { LongTaskAgentTaskReport } from "./longTaskAgentRunner/longTaskAgentTaskReport.ts";

import type { LongTaskAgentOutput } from "./longTaskAgentRunner/longTaskAgentOutput.ts";
import type { LongTaskAgent } from "./longTaskAgentRunner/longTaskAgent.ts";
import type { LongTaskAgentTaskReport } from "./longTaskAgentRunner/longTaskAgentTaskReport.ts";
import type { LongTaskAgentReport } from "./longTaskAgentRunner/longTaskAgentReport.ts";
import type { LongTaskAgentRunnerOptions } from "./longTaskAgentRunner/longTaskAgentRunnerOptions.ts";

/** transcript 上限（字符）：报告可读即可，避免长输出把进程内存撑爆。 */
const TRANSCRIPT_LIMIT = 100_000;

/**
 * 长任务 **agent 端到端跑批器**（2026-11-15，R9/M77）。
 *
 * 为什么需要：`LongTaskCatalog` 只有定义/沙箱/验收/聚合，缺的是「谁来执行 agent 回合」——
 * 原 `scripts/eval/longTasks.mjs` 因此只能打印命令并 skip（本仓无 attestkern CLI）。
 * 本类把「物化隔离仓 → 跑注入的 agent → 机械验收 → 聚合 pass@1/pass@k + 失败拆解」收成
 * 一条可判据的链路；**不绑定模型/传输**（agent 是注入函数），因此测试可用假 runner 钉住
 * 编排语义，生产可接内核 `Agent` 或任意外部 harness。
 */
export class LongTaskAgentRunner {
  private readonly files: Pick<typeof import('node:fs'), 'existsSync' | 'mkdirSync' | 'rmSync'>;
  private readonly now: () => number;
  /** 沙箱物化服务（缺省真实实现）。 */
  private readonly sandboxes: Pick<LongTaskSandbox, 'build'>;

  public constructor(files: LongTaskAgentRunner['files'], now: LongTaskAgentRunner['now'],
    sandboxes: Pick<LongTaskSandbox, 'build'> = new LongTaskSandbox()) {
    this.files = files;
    this.now = now;
    this.sandboxes = sandboxes;
  }

  /**
   * 跑一批任务（每任务 k 次）。
   * @param options 任务、目录、注入 runner 与重复次数。
   * @returns 逐任务结果 + 聚合 + 失败拆解。
   */
  public async run(options: LongTaskAgentRunnerOptions): Promise<LongTaskAgentReport> {
    const k = Math.max(1, options.k ?? 1);
    const scale = options.timeoutScale ?? 1;
    const fixturesRoot = join(options.tasksDir, 'fixtures');
    const verifiersRoot = join(options.tasksDir, 'verifiers');
    this.files.mkdirSync(options.rootDir, { recursive: true });
    const tasks: LongTaskAgentTaskReport[] = [];
    for (const spec of options.specs) {
      const runs: LongTaskRun[] = [];
      for (let index = 0; index < k; index += 1) {
        const run = await this.runOne({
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
      tasks.push({ id: spec.id, tier: spec.tier, summary: LongTaskMetrics.summarizeTask(runs), runs });
    }
    // 按难度分档聚合（R5）：每档一份数据；区分度判据 = L2/L3 档 pass@1 < 1.0（有失败可改进）。
    const TIER_KEYS = ['L1', 'L2', 'L3'] as const;
    const tiers: Partial<Record<'L1' | 'L2' | 'L3', LongTaskAggregate>> = {};
    for (const tierKey of TIER_KEYS) {
      const group = tasks.filter((task) => task.tier === tierKey);
      if (group.length > 0) {
        tiers[tierKey] = LongTaskMetrics.aggregate(group.map((task) => ({ id: task.id, runs: [...task.runs] })));
      }
    }
    return {
      tasks,
      aggregate: LongTaskMetrics.aggregate(tasks.map((task) => ({ id: task.id, runs: [...task.runs] }))),
      breakdown: LongTaskFailureBreakdownCounter.summarize(tasks),
      tiers,
    };
  }

  /**
   * 单次运行：物化 → 注入验证器 → agent → 验收 → 期望文件 → 清理。
   * @param deps 任务与依赖。
   * @returns 一次运行结果。
   */
  private async runOne(deps: {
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
    const sandbox = this.sandboxes.build({
      spec: deps.spec,
      fixturesRoot: deps.fixturesRoot,
      rootDir: deps.rootDir,
      initGit: true,
    });
    const verifier = resolve(deps.verifiersRoot, `${deps.spec.id}.mjs`);
    const started = this.now();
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
        wallMs: Math.round(this.now() - started),
        transcript: `agent error: ${ErrorMessage.of(error)}`,
      };
    }
    const runVerifier = deps.verify ?? LongTaskVerify.run;
    const verify = await runVerifier(deps.spec, sandbox.dir, verifier).catch((error: unknown) => ({
      command: deps.spec.verifyCommand,
      ok: false,
      exitCode: -1,
      output: `verify error: ${ErrorMessage.of(error)}`,
    }));
    const missingFiles = deps.spec.expectedFiles.filter((file) => !this.files.existsSync(join(sandbox.dir, file)));
    const run: LongTaskRun = {
      // 任务成功 = **机械验收通过且声明产物在位**。退出码/预算截断属于成本与限制信号：
      // 2026-11-15 实测 batch-rename 第 2 次运行已通过 verify、产物齐全，却因 token 预算
      // 截断（exitCode=1）被记 FAIL——把「花超了」误判成「没做成」。两者分开记，
      // 失败拆解里的 nonzeroExit 仍保留预算/异常信号。
      ok: !outcome.timedOut && verify.ok && missingFiles.length === 0,
      tokens: outcome.tokens,
      wallMs: outcome.wallMs,
      steps: outcome.steps,
      ...(outcome.usage !== undefined ? { usage: outcome.usage } : {}),
      // P3 可观测性：结构化停止原因透传（回执归因 agent-stopped 不再解析文本）。
      ...(outcome.stopReason !== undefined ? { stopReason: outcome.stopReason } : {}),
      exitCode: outcome.exitCode,
      timedOut: outcome.timedOut,
      verifyOk: verify.ok,
      missingFiles,
      transcript: `${outcome.transcript}\n\n[verify ${deps.spec.verifyCommand}]\n${verify.output}`.slice(
        -TRANSCRIPT_LIMIT,
      ),
    };
    if (!deps.keepSandboxes) {
      this.files.rmSync(sandbox.dir, { recursive: true, force: true });
    }
    return run;
  }
}

export const longTaskAgentRunner = new LongTaskAgentRunner({ existsSync, mkdirSync, rmSync }, () => performance.now());
