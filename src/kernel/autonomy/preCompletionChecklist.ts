/**
 * 收尾检查清单（PreCompletionChecklist，2026-10-24）。
 *
 * 解决的问题：模型可以在**没有跑过任务验证命令**的情况下直接输出结论 —— 现有完成闸门
 * （`TurnEndCompletionGate`）只在「本回合改过文件」且工作区探测得到测试命令时才会现跑一次；
 * 长时程任务明明在 `features.json` 里声明了 `verifyCommand`，这条声明却没有任何执行点。
 *
 * 本类实现 `CompletionGate` 端口，作为**已有闸门外层**接入（`TurnRunner` 只认识端口）：
 *  1. 写时自验证（`SelfVerifyingToolPort.lastFailure`）已有失败摘要 ⇒ 原样回灌（与既有闸门口径一致）；
 *  2. 否则先问内层闸门；内层有结论就沿用（不重复跑两套验证）；
 *  3. 否则读任务状态：配置了 `verifyCommand` 且**未通过** ⇒ 注入一次「先验证再结束」提示。
 *
 * 有界性：`used` 标记保证同一实例最多注入一次；`TurnRunner` 本身也保证每回合至多问一次闸门
 * （第二次宣告完成直接放行并如实记 `unverified`）——两道保险共同防「验证-重试」死循环。
 *
 * 失败取向：命令**跑不起来**（工具链缺失 / spawn 失败）一律 fail-open，不阻断收尾；命令跑了但
 * 退出码非 0 / 超时 ⇒ 视为未通过并注入一次提示（这正是本类要拦截的「过早宣布完成」）。
 */

import type { CompletionGate } from '../../contracts/ports/runtime/completionGate/completionGate.ts';
import type { VerificationSummary } from '../../contracts/ports/runtime/completionGate/verificationSummary.ts';
import { HarnessTexts } from '../core/api/messages.ts';
import type { PreCompletionChecklistDeps } from "./preCompletionChecklist/preCompletionChecklistDeps.ts";
export type { PreCompletionChecklistDeps } from "./preCompletionChecklist/preCompletionChecklistDeps.ts";

/** 回灌文本里保留的输出上限（字符数）：只要可定位失败，不要把 64KB 日志灌进上下文。 */
const MAX_DIGEST_CHARS = 2_000;

/**
 * 收尾检查清单闸门。
 */
export class PreCompletionChecklist implements CompletionGate {
  /** 闸门种类：有内层闸门时沿用其触发条件；独立存在时按 `status` 处理（任何宣告都问一次）。 */
  public readonly kind: 'status' | 'turn-end';
  /** 是否已经注入过一次（有界性：防死循环）。 */
  private used = false;
  /** 构造依赖。 */
  private readonly deps: PreCompletionChecklistDeps;
  public readonly observeRevision: CompletionGate['observeRevision'];

  /**
   * @param deps 任务状态、可选内层闸门与写时自验证失败读取器。
   */
  public constructor(deps: PreCompletionChecklistDeps) {
    this.deps = deps;
    this.observeRevision = deps.inner?.observeRevision ?? deps.observeRevision;
    this.kind = deps.inner?.kind ?? 'status';
  }

  private latest: VerificationSummary | undefined;
  private attempt?: { key: string; result: ReturnType<NonNullable<CompletionGate['assess']>> };

  public async priorIssue(sessionId: string): ReturnType<NonNullable<CompletionGate['priorIssue']>> {
    const issue = await this.deps.inner?.priorIssue?.(sessionId, !!this.deps.protocol.read().verifyCommand);
    if (issue) this.latest = { schemaVersion: 1, source: 'checklist', state: 'not-run', reason: issue };
    return issue;
  }

  /** 收尾只读。复核工作区版本不会触发验证命令。 */
  public async progress(signal?: AbortSignal): Promise<VerificationSummary | undefined> {
    const result = this.latest;
    if (result?.state === 'passed' && (!result.revision || result.revision !== await this.observeRevision?.(signal))) {
      return { ...result, state: 'stale', reason: 'final-revision-unconfirmed' };
    }
    return result;
  }

  public async assess(
    sessionId: string, signal?: AbortSignal, turn?: Parameters<NonNullable<CompletionGate['assess']>>[2],
  ): ReturnType<NonNullable<CompletionGate['assess']>> {
    signal?.throwIfAborted();
    const command = this.deps.protocol.read().verifyCommand;
    const inner = this.deps.inner;
    let primary: VerificationSummary | undefined;
    if (inner?.assess && (inner.kind === 'status' || !this.deps.lastFailure?.(sessionId)?.trim())) {
      const result = await inner.assess(sessionId, signal, turn);
      signal?.throwIfAborted();
      primary = result.verification;
      if (!command || result.blocker || !this.deps.evidence
        || primary.state === 'stale' || primary.state === 'failed' || primary.state === 'cancelled') {
        this.latest = primary;
        return result;
      }
      const sameCommand = primary.commandId === this.deps.evidence.commandId(command);
      if (sameCommand || primary.reason === 'cooldown' || primary.reason.startsWith('budget-')) {
        this.latest = primary;
        return primary.state === 'passed' ? result
          : { verification: primary, blocker: '必要的宿主验证未通过或未获执行额度。' };
      }
    } else {
      const last = this.deps.lastFailure?.(sessionId);
      const blocker = last?.trim()
        ? HarnessTexts.checklist('lastFailure', { digest: PreCompletionChecklist.digest(last) })
        : await inner?.verify(sessionId, signal);
      if (blocker?.trim() || !command) {
        this.latest = { schemaVersion: 1, source: 'checklist', state: blocker ? 'failed' : 'not-run',
          reason: blocker ? 'checklist-blocked' : 'no-current-evidence' };
        return { blocker, verification: this.latest };
      }
    }
    // 同一回合、同一计划和版本才共享派发结果，改动后重新核对额度。
    const budget = this.deps.withBudget ?? inner?.withBudget;
    const revision = primary?.revision ?? await this.observeRevision?.(signal);
    signal?.throwIfAborted();
    const key = JSON.stringify([sessionId, turn?.id, primary?.planId, command, revision]);
    if (this.attempt?.key !== key || (!revision && this.observeRevision)) {
      const result = command && budget
        ? budget(sessionId, command, attemptId => this.run(signal, attemptId), turn?.id)
        : this.run(signal);
      this.attempt = { key, result };
    }
    const result = await this.attempt.result;
    signal?.throwIfAborted();
    const extra = result.verification;
    if (primary && primary.state !== 'not-run' && extra.state === 'passed' && !result.blocker) {
      const same = primary.revision && primary.revision === extra.revision && extra.before === extra.revision;
      const remaining = primary.remainingRuns === undefined ? extra.remainingRuns
        : Math.min(primary.remainingRuns, extra.remainingRuns ?? primary.remainingRuns);
      this.latest = {
        ...primary, ...(remaining !== undefined && { remainingRuns: remaining }),
        ...(primary.state === 'passed' && !same && { state: 'stale' as const, reason: 'checklist-revision-changed' }),
      };
      return { verification: this.latest, additional: extra, blocker: undefined };
    }
    this.latest = extra;
    return this.deps.evidence && !result.blocker && extra.state !== 'passed'
      ? { verification: extra, blocker: '必要的额外检查未获确认。' } : result;
  }

  public async verify(sessionId: string, signal?: AbortSignal): Promise<string | undefined> {
    if (this.used) return undefined;
    const { blocker } = await this.assess(sessionId, signal);
    if (blocker) this.used = true;
    return blocker;
  }

  private async run(signal?: AbortSignal, attemptId?: string): ReturnType<NonNullable<CompletionGate['assess']>> {
    const before = await this.observeRevision?.(signal);
    signal?.throwIfAborted();
    const result = await this.deps.protocol.verify({ signal, attemptId });
    signal?.throwIfAborted();
    if (!result.ran) {
      return { blocker: undefined, verification: {
        schemaVersion: 1, source: 'checklist', state: 'inconclusive', reason: result.denied ? 'denied' : 'unavailable',
        ...(attemptId && { attemptId }),
      } };
    }
    const after = await this.observeRevision?.(signal);
    signal?.throwIfAborted();
    const assessed = this.deps.evidence?.assess(result, before, after);
    const verification: VerificationSummary = assessed?.verification ?? {
      schemaVersion: 1, source: 'checklist', state: 'inconclusive', reason: 'no-confirmed-checklist-report',
    };
    if (result.ok && verification.state !== 'failed') return {
      verification, blocker: assessed?.blocker ? '宿主验证结果未获确认。' : undefined,
    };
    const reason = result.timedOut ? HarnessTexts.checklist('verifyTimeout', {}) :
      HarnessTexts.checklist('verifyFailed', { exit: String(result.exitCode ?? 'null') });
    return { verification, blocker: HarnessTexts.checklist('notPassed', {
      reason, command: result.command === 'npm test' ? 'npm test' : '宿主验证',
      output: '请在宿主端查看验证详情。',
    }) };
  }

  /**
   * 把验证输出压成可回灌的摘要（保留尾部，去掉首尾空白）。
   * @param text 原始输出。
   * @returns 截断后的文本；空输出返回 `（无输出）`。
   */
  private static digest(text: string): string {
    const trimmed = text.trim();
    if (trimmed === '') return HarnessTexts.checklist('noOutput', {});
    return trimmed.length > MAX_DIGEST_CHARS
      ? `…${trimmed.slice(trimmed.length - MAX_DIGEST_CHARS)}`
      : trimmed;
  }
}
