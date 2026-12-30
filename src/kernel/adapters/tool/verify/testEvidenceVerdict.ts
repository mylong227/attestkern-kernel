import { TestCountParser } from './testCountParser.ts';
import type { TestCountReport } from './testCountParser.ts';
import { VerificationScope } from '../../../../foundation/verificationScope.ts';
import { AttestError, ErrorCode } from '../../../../contracts/errors/attestError.ts';
import type { TestRunOutcome } from '../../../../contracts/ports/runtime/testRunOutcome.ts';
import type { VerificationPlan } from '../../../../contracts/ports/runtime/completionGate/verificationPlan.ts';
import type { VerificationSummary } from '../../../../contracts/ports/runtime/completionGate/verificationSummary.ts';

/**
 * 「退出码 0 是否等于验证通过」的**单一判据源**（2026-12-12 CR R4/p19-3）。
 *
 * 背景：`TurnEndCompletionGate.unverifiedOf` 曾独占「零测试 ≠ 通过 / 计数与退出码不一致」
 * 判据，而父会话在写时自验证开启时走 `kind:'status'`（只读 `SelfVerifyingToolPort.lastFailure`），
 * 后者只看 `exitCode !== 0` ⇒ `exit 0 + # tests 0` 在父会话路径上被当成通过。
 *
 * 现在两个消费点（`SelfVerifyingToolPort.runTests` 与 `TurnEndCompletionGate`）都调用本类，
 * 判据只有一份；各自只负责加自己的前缀与是否落 `lastFailure`。
 */
export class TestEvidenceVerdict {
  /** 对外只提供命令标识，不携带原始参数。 */
  /** 只展示两个固定命令的名字，任何命令的进程输出都要单独处理。 */
  public static publicCommand(command: string): string | undefined {
    return command === 'npm test' || command === 'node --test' ? command : undefined;
  }

  public static commandId(command: string): string {
    return VerificationScope.digest(command);
  }

  /**
   * @param report 计数报告。
   * @param command 实际执行的验证命令（回灌文本里要给出可执行线索）。
   */
  public static coverageId(paths: readonly string[]): string {
    return VerificationScope.paths(paths);
  }

  /** 只对账已授权的尝试。计划有缺口或还有必跑项时不得推断成功。 */
  public static bind(summary: VerificationSummary, plan: VerificationPlan): VerificationSummary {
    const check = plan.checks.find(item => item.directory === summary.directory
      && this.commandId(item.command) === summary.commandId);
    if (summary.planId && summary.planId !== plan.planId) {
      return summary.state === 'passed'
        ? { ...summary, state: 'inconclusive', reason: 'plan-changed' } : summary;
    }
    const covered = check && check.paths.length > 0 && this.coverageId(check.paths) === summary.coverageId;
    const completedChecks = covered && summary.state === 'passed' && summary.attemptId ? 1 : 0;
    const bound = {
      ...summary, requiredChecks: plan.checks.length, completedChecks,
      ...(plan.planId ? { planId: plan.planId } : {}),
    };
    if (summary.state !== 'passed') return bound;
    if (plan.planId && !plan.gaps.length && completedChecks === 1 && plan.checks.length === 1) return bound;
    return { ...bound, state: 'inconclusive', reason: plan.gaps.length ? 'plan-gaps'
      : check && !covered ? 'unproven-path-coverage' : 'missing-required-checks' };
  }

  private constructor(
    private readonly report: TestCountReport,
    private readonly command: string,
  ) {}

  /**
   * 解析一次命令输出。
   * @param command 实际执行的命令文本。
   * @param output 合并后的输出文本。
   * @returns 判据实例。
   */
  public static of(command: string, output: string): TestEvidenceVerdict {
    return new TestEvidenceVerdict(TestCountParser.parse(command, output), command);
  }

  /** 计数报告（供消费点写入摘要/遥测）。 */
  public get counts(): TestCountReport {
    return this.report;
  }

  /** 不把拒绝、命令不可用或异常消息伪装成用例失败。 */
  public static unavailable(source: 'after-write' | 'turn-end', error: Error | undefined): VerificationSummary {
    if (error instanceof AttestError && error.code === ErrorCode.CONFLICT) {
      return { schemaVersion: 1, source, state: 'stale', reason: 'changed-before-dispatch' };
    }
    const denied = error instanceof AttestError && error.code === ErrorCode.PERMISSION_DENIED;
    return { schemaVersion: 1, source, state: 'inconclusive', reason: denied ? 'denied' : 'unavailable' };
  }

  /** 命令只保留稳定标识。测试通过需要独立运行证据、完整覆盖及一致的执行前后版本。 */
  public summarize(outcome: TestRunOutcome, observation: {
    readonly source: 'after-write' | 'turn-end';
    readonly narrowed: boolean;
    readonly before: string | undefined;
    readonly after: string | undefined;
  }): VerificationSummary {
    const { before, after, narrowed, source } = observation;
    const counts = outcome.confirmedTests ?? this.report;
    const facts = {
      schemaVersion: 1 as const,
      source,
      commandId: TestEvidenceVerdict.commandId(this.command),
      ...(outcome.attemptId ? { attemptId: outcome.attemptId } : {}),
      ...(outcome.confirmedTests?.coveredPaths ? {
        coverageId: TestEvidenceVerdict.coverageId(outcome.confirmedTests.coveredPaths),
      } : {}),
      scope: narrowed ? 'narrowed' as const : 'workspace-command' as const,
      directory: '.' as const,
      ...(before ? { before } : {}),
      ...(after ? { revision: after } : {}),
      exitCode: outcome.exitCode,
      truncated: outcome.truncated === true,
      counts: { runner: this.report.runner, total: counts.total, passed: counts.passed, failed: counts.failed },
    };
    const issue = (reason: string): VerificationSummary => ({ ...facts, state: 'inconclusive', reason });
    if (outcome.timedOut) return issue('timeout');
    if (before && after && before !== after) return { ...facts, state: 'stale', reason: 'changed-during-check' };
    if (outcome.exitCode !== null && outcome.exitCode !== 0) {
      return { ...facts, state: 'failed', reason: 'nonzero-exit' };
    }
    if (this.report.failed > 0 || counts.failed > 0) {
      return { ...facts, state: 'failed', reason: 'failed-tests' };
    }
    if (outcome.truncated) return issue('truncated');
    if (outcome.exitCode !== 0) return issue('missing-exit');
    if (this.report.ambiguous) return issue('ambiguous-summary');
    if (this.report.zeroEvidence || outcome.confirmedTests?.total === 0) return issue('zero-tests');
    if (!Number.isSafeInteger(counts.total) || counts.total <= 0
      || counts.total !== counts.passed || counts.failed !== 0) return issue('incomplete-counts');
    if (this.report.total > 0 && (this.report.total !== counts.total || this.report.passed !== counts.passed)) {
      return issue('inconsistent-counts');
    }
    if (narrowed) return issue('narrowed-command');
    if (!before?.trim() || !after?.trim()) return issue('unobserved-revision');
    if (!outcome.confirmedTests) return issue('unconfirmed-output');
    return { ...facts, state: 'passed', reason: 'confirmed-tests' };
  }

  /**
   * 退出码为 0 时仍**不得**判为通过的原因。
   *
   * 只认显式证据：拿不到汇总行（日志被截断 / 命令不是测试运行器）时返回 undefined，
   * 避免把增强做成环境检测器。
   * @returns 可回灌的拦截文本；无证据时为 undefined。
   */
  public blocker(): string | undefined {
    if (this.report.ambiguous) {
      return '验证输出含多段或不一致的汇总，无法确认本次测试结果。请将检查拆开执行。';
    }
    if (this.report.zeroEvidence) {
      return (
        `验证命令**一条测试都没跑**（零测试 ≠ 通过，runner=${String(this.report.runner)}）。\n` +
        `请确认验证命令的路径/过滤器没有落空（例如 glob 未匹配到任何测试文件、构建产物缺失），` +
        `并在结论里如实说明"未验证"或修好路径后重试。`
      );
    }
    if (this.report.failed > 0) {
      return (
        `验证命令报告了 ${String(this.report.failed)} 个失败用例，但退出码为 0。\n` +
        `（解析：total=${String(this.report.total)} passed=${String(this.report.passed)} failed=${String(this.report.failed)}）` +
        ` 退出码与计数不一致时以**计数**为准，请先查清为何未以非零退出。`
      );
    }
    return undefined;
  }
}
