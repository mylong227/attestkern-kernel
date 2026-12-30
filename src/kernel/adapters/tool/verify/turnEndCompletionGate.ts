import type { CompletionGate } from '../../../../contracts/ports/runtime/completionGate/completionGate.ts';
import type { VerificationSummary } from '../../../../contracts/ports/runtime/completionGate/verificationSummary.ts';
import type { TestCommandRunner } from '../../../../contracts/ports/runtime/testCommandRunner.ts';
import { SelfVerifyPolicy } from './selfVerifyPolicy.ts';
import { VerificationBudget } from './verificationBudget.ts';
import { TestEvidenceVerdict } from './testEvidenceVerdict.ts';
import { TestFailureDigest } from './testFailureDigest.ts';
import type { TurnEndCompletionGateDeps } from "./turnEndCompletionGate/turnEndCompletionGateDeps.ts";
export type { TurnEndCompletionGateDeps } from "./turnEndCompletionGate/turnEndCompletionGateDeps.ts";

/**
 * 回合完成闸门：在回合末尾跑一次验证命令，未通过即返回可读摘要。
 */
export class TurnEndCompletionGate implements CompletionGate {
  public readonly observeRevision: CompletionGate['observeRevision'];
  private readonly budget: VerificationBudget;
  public readonly priorIssue: NonNullable<CompletionGate['priorIssue']>;
  public readonly withBudget: NonNullable<CompletionGate['withBudget']>;
  /** 闸门种类（`TurnRunner` 据此决定是否要求「本回合改过文件」）。 */
  public readonly kind = 'turn-end' as const;

  /** 生效策略。 */
  private readonly policy: SelfVerifyPolicy;
  /** 工作区根。 */
  private readonly workspaceRoot: string;
  /** 命令执行器。 */
  private readonly runner: TestCommandRunner;
  private readonly dispatch: TurnEndCompletionGateDeps['dispatch'];

  /**
   * @param deps 策略、工作区根与可选执行器/环境。
   */
  public constructor(deps: TurnEndCompletionGateDeps) {
    this.policy = deps.policy;
    this.budget = deps.budget ?? new VerificationBudget();
    this.workspaceRoot = deps.workspaceRoot;
    this.priorIssue = this.budget.priorIssue.bind(this.budget);
    this.withBudget = this.budget.additional(deps.workspaceRoot, deps.policy);
    this.runner = deps.runner;
    this.dispatch = deps.dispatch;
    this.observeRevision = deps.observeRevision;
  }

  /**
   * 跑一次验证命令。
   * @param sessionId 审批归属的会话 id。
   * @param signal 回合取消信号。
   * @returns 未通过时的可读摘要。
   */
  public async verify(sessionId: string, signal?: AbortSignal | undefined): Promise<string | undefined> {
    return (await this.assess(sessionId, signal)).blocker;
  }

  /** 预占本会话的命令次数。缺少确认材料时保留执行事实，不宣称通过。 */
  public async assess(
    sessionId: string, signal?: AbortSignal, turn?: Parameters<NonNullable<CompletionGate['assess']>>[2],
  ): Promise<{
    readonly verification: VerificationSummary;
    readonly blocker: string | undefined;
  }> {
    signal?.throwIfAborted();
    const scope = { owner: sessionId, actor: sessionId, root: this.workspaceRoot, turnId: turn?.id };
    const { reason, runs, failed, attemptId } = await this.budget.claim(scope, this.policy);
    const remainingRuns = Math.max(0, this.policy.maxRunsPerSession - runs);
    if (reason) {
      return {
        verification: { schemaVersion: 1, state: 'not-run', source: 'turn-end', reason, remainingRuns,
          ...(failed && { previous: { schemaVersion: 1, state: 'failed', source: 'turn-end', reason: 'previous-failure' } }) },
        blocker: failed ? '[完成闸门] 先前的失败尚未通过复验。' : undefined,
      };
    }
    const command = this.policy.command;
    const label = TestEvidenceVerdict.publicCommand(command);
    let settling = false;
    try {
      const before = await this.observeRevision?.(signal);
      signal?.throwIfAborted();
      const outcome = await this.runner.run(
        command, this.workspaceRoot, this.policy.timeoutMs, this.policy.maxOutputBytes, sessionId, signal, attemptId, this.dispatch,
      );
      signal?.throwIfAborted();
      const after = await this.observeRevision?.(signal);
      signal?.throwIfAborted();
      const verdict = TestEvidenceVerdict.of(command, outcome.output);
      const raw = {
        ...verdict.summarize(outcome, { before, after, source: 'turn-end', narrowed: false }), remainingRuns,
      };
      if (!this.budget.matchesAttempt(attemptId, raw)) {
        return { verification: this.budget.mismatch('turn-end'), blocker: '[完成闸门] 验证尝试编号不匹配，请先对账。' };
      }
      const verification = turn?.bind?.(raw) ?? raw;
      settling = true;
      await this.budget.settle(scope, runs, verification);
      if (outcome.timedOut) {
        const blocker = `[完成闸门] 回合结束验证命令超时（${String(this.policy.timeoutMs)}ms）：${label ?? '宿主验证'}。` +
          '请缩小验证范围（例如只跑相关测试文件）后重试，或在结论里说明为何无法验证。';
        return { verification, blocker };
      }
      if (outcome.exitCode !== 0) {
        const digest = TestFailureDigest.publicSummary(outcome.output, this.policy.maxDigestLines);
        return {
          verification,
          blocker: `[完成闸门] 回合结束验证未通过（exit=${String(outcome.exitCode)}）：${label ?? '宿主验证'}\n${digest}`,
        };
      }
      const blocker = verdict.blocker() ?? (verification.state === 'failed' ? '受信测试报告中存在失败用例。' : undefined);
      return { verification, blocker: blocker === undefined ? undefined : `[完成闸门] ${blocker}` };
    } catch (error) {
      const unavailable = {
        ...TestEvidenceVerdict.unavailable('turn-end', error instanceof Error ? error : undefined),
        ...(attemptId && { attemptId }), remainingRuns,
        ...(signal?.aborted && { state: 'cancelled' as const, reason: 'cancelled' }),
      };
      if (!settling) await this.budget.settle(scope, runs, unavailable);
      signal?.throwIfAborted();
      const reason = TestFailureDigest.publicSummary(error instanceof Error ? error.message : '', 1);
      return {
        verification: unavailable,
        blocker: `[完成闸门] 无法验证：${reason}`,
      };
    }
  }
}
