import type { CompletionGate } from '../../../contracts/ports/runtime/completionGate/completionGate.ts';
import type { VerificationSummary } from '../../../contracts/ports/runtime/completionGate/verificationSummary.ts';
import type { TodoPort } from '../../../contracts/ports/runtime/todo/todoPort.ts';
import type { TurnDiffTrackerPort } from '../../../contracts/ports/runtime/turnDiffTracker/turnDiffTrackerPort.ts';
import { HarnessTexts } from '../harnessTexts/harnessTexts.ts';
import { TurnReview } from './turnReview.ts';
import { StepCancellation } from '../../../foundation/stepCancellation.ts';
import { EvidenceLedger } from '../evidenceLedger.ts';
import type { SessionRecorder } from '../sessionRecorder.ts';
import { TurnFailureLedger } from '../turnFailureLedger.ts';
import type { CompletionClaim } from "./turnCompletionJudge/completionClaim.ts";
export type { CompletionAction } from "./turnCompletionJudge/completionAction.ts";
export type { CompletionClaim } from "./turnCompletionJudge/completionClaim.ts";
export type { TurnCompletionJudgeOptions } from "./turnCompletionJudge/turnCompletionJudgeOptions.ts";

import type { CompletionAction } from "./turnCompletionJudge/completionAction.ts";

import type { TurnCompletionJudgeOptions } from "./turnCompletionJudge/turnCompletionJudgeOptions.ts";

/** 「等待用户确认/决策」类待办的识别口径（必须出现用户维度，避免误伤技术等待）。 */
const USER_DECISION_GATE =
  /等(待|着)?用户.{0,8}(确认|决策|拍板|定夺|选择)|需要用户.{0,4}(确认|决策|拍板|定夺|选择)/u;

/**
 * 回合完成判定器：模型声明完成后，按「证据下限 → 完成闸门 → 独立审查 → 未完成待办」
 * 决定继续、纠偏还是收尾。
 *
 * 从 `TurnRunner` 按职责缝抽出：主循环只负责步进与终止，本类负责「这一次声明算不算完成」。
 * 首次失败最多回灌一次。只有确认版本已改变的结构化闸门才可复核一次。
 */
export class TurnCompletionJudge {
  /** 会话记录器。 */
  private readonly recorder: SessionRecorder;
  /** 完成闸门（可选）。 */
  private readonly completionGate: CompletionGate | undefined;
  /** 变更追踪器（可选）。 */
  private readonly turnDiff: TurnDiffTrackerPort | undefined;
  /** 独立审查端口（可选）。 */
  public readonly review: TurnReview;
  /** reviewer 是否阻断。 */
  private readonly reviewBlock: boolean;
  /** 待办端口（可选）。 */
  private readonly todo: TodoPort | undefined;
  /** 验证失败签名台账。 */
  private readonly failureLedger: TurnFailureLedger;

  /**
   * @param options 完成判定装配项（闸门 / 审查 / 待办 / 失败签名台账）。
   */
  public constructor(options: TurnCompletionJudgeOptions) {
    this.recorder = options.recorder;
    this.completionGate = options.completionGate;
    this.turnDiff = options.turnDiff;
    this.review = new TurnReview(options);
    this.reviewBlock = options.reviewBlock === true;
    this.todo = options.todo;
    this.failureLedger = options.failureLedger ?? new TurnFailureLedger();
  }

  /**
   * 文本步后的收尾判定：完成闸门优先，其次检查未完成待办。
   * @param claim 完成判定状态（就地更新）。
   * @param sessionId 会话 id。
   * @param steps 当前步数。
   * @param todoReminded 待办纠偏是否已用过。
   * @returns `retry` 继续改；`nudge` 已注入待办纠偏、继续执行；`done` 允许收尾。
   */
  public async judge(
    claim: CompletionClaim,
    sessionId: string,
    steps: number,
    todoReminded: boolean,
    signal?: AbortSignal | undefined,
  ): Promise<CompletionAction> {
    const verdict = await this.handleClaim(claim, sessionId, steps, signal);
    if (verdict === 'retry') {
      return 'retry';
    }
    // `close` + 已 gated（VRR-Stop / 二次宣告）表示「不再修复、直接收尾」：
    // 旧实现吞掉 close 继续走待办纠偏，pending todo 会把「已判定失败/已放行」的回合又拉回 nudge。
    if (claim.gated || claim.priorReviewState !== undefined) {
      return 'done';
    }
    if (todoReminded) {
      return 'done';
    }
    const open = this.openTodos(sessionId);
    if (open.length === 0) {
      return 'done';
    }
    const gates: string[] = [];
    const others: string[] = [];
    for (const item of open) {
      (USER_DECISION_GATE.test(item.content) ? gates : others).push(item.content);
    }
    this.recorder.system(TurnCompletionJudge.todoNudgeText(gates, others));
    return 'nudge';
  }

  /**
   * 处理「模型宣布完成」：问一次完成闸门，决定回灌重试还是允许收尾。
   *
   * 有界性：闸门每回合至多跑一次；二次宣告完成时无法再核验，只能放行——但必须如实记
   * `unverified`，否则上层会把「放行」读成「验证通过」。
   * @param claim 本回合的完成判定状态（就地更新）。
   * @param sessionId 会话 id。
   * @param steps 当前步数（日志）。
   * @returns `retry` 已回灌失败摘要；`close` 允许收尾。
   */
  private async handleClaim(
    claim: CompletionClaim,
    sessionId: string,
    steps: number,
    signal: AbortSignal | undefined,
  ): Promise<'retry' | 'close'> {
    const retryReview = claim.priorReviewState !== undefined;
    if (retryReview) {
      StepCancellation.throwIfCancelled(signal);
      if (!this.review.changedAfterBlock(claim, sessionId)) return 'close';
      claim.reviewRetryUsed = true;
      claim.verificationState = claim.priorReviewState ?? 'unverified';
    }
    // VER-02：证据账本下限——有工具调用但全部失败时，不允许“通过”完成。
    const repaired = retryReview || (claim.gated && await this.recheck(claim, sessionId, signal));
    if (
      (!claim.gated || repaired) &&
      !EvidenceLedger.hasCompletionEvidence(this.recorder.eventsSinceTurnStart())
    ) {
      claim.verificationState = 'unverified';
      this.recorder.diagnostics?.warn('turn.evidence.missing', { steps, sessionId });
    }
    // R10/A2：结论引用检查——写类工具成功、收尾文本却零引用 ⇒ 假完成，记 unverified。
    // 只改验证状态、不阻断收尾（CompletionGate 语义与重试次数不变）：引用缺失是质量信号，
    // 不是安全边界；空文本 / 纯问答在 CitationChecker 内部已放行，不与 VER-02 重复惩罚。
    if ((!claim.gated || repaired) && claim.verificationState === 'not-run') {
      const verdict = EvidenceLedger.citationVerdictOf(
        this.recorder.eventsSinceTurnStart(),
        this.recorder.lastAssistantText(),
        { workspaceChanged: (this.turnDiff?.changedCount(sessionId) ?? 0) > 0 },
      );
      if (!verdict.ok) {
        claim.verificationState = 'unverified';
        this.recorder.diagnostics?.warn('turn.citation.missing', {
          steps,
          sessionId,
          reason: verdict.reason ?? '',
        });
      }
    }
    const digest = claim.gated && !retryReview ? undefined : await this.completionDigest(claim, sessionId, signal);
    if (digest !== undefined && digest !== '') {
      if (retryReview) {
        claim.verificationState = 'failed';
        return 'close';
      }
      // U2-2 VRR-Stop：与上一轮完全相同的失败签名说明 verify-repair 在原地打转，
      // 停止注入「再修」并如实记 failed；不同签名才允许下一轮。
      const signature = this.failureLedger.signatureOf(digest) ?? '';
      if (signature !== '' && this.failureLedger.sameAsLast(sessionId, signature)) {
        claim.gated = true;
        claim.verificationState = 'failed';
        this.recorder.diagnostics?.warn('turn.completion_gate.vrr_stop', { steps, sessionId });
        this.recorder.system(HarnessTexts.completion('vrrStop', { digest }));
        return 'close';
      }
      this.failureLedger.record(sessionId, signature);
      claim.priorGateState = claim.verificationState;
      claim.gated = true;
      claim.verificationState = 'failed';
      this.recorder.diagnostics?.warn('turn.completion_gate.blocked', { steps, sessionId });
      // 2026-12-12 CR3：闸门回灌必须标 synthetic——否则 `TaskQueryDeriver.derive`（只跳过 synthetic）
      // 会把它当成本回合任务文本，repo-map / 工具暴露 / 检索在本回合余下步骤按「验证未通过」检索。
      this.recorder.user(HarnessTexts.completion('gateBlocked', { digest }), undefined, undefined, true);
      return 'retry';
    }
    // 2026-11-12 审计 P1：闸门未产出失败摘要（verification 通过/未跑）⇒ 打转链条已断，
    // 清除上一次失败签名——「连续重复失败」要求两次失败**相邻**；旧实现从不清除，
    // 隔了 N 次成功回合的两次同签名失败也会误触发 VRR-Stop。
    // 2026-12-12 CR R4/p13-3：**只有本次真的问过闸门且放行才清**。`claim.gated` 为真表示
    // 本回合已问过闸门（回灌失败摘要或 VRR-Stop），此刻的「无摘要」只是没再核验，
    // 不能当成「验证通过」——旧实现无条件 clear，把刚记下的同签名擦掉，
    // 跨回合的同签名 VRR-Stop 止损几乎不生效。
    if (!claim.gated || repaired) {
      this.failureLedger.clear(sessionId);
    }
    // 初审与复审都受原回合的取消、时间和模型预算限制，复审不能再发修复指令。
    if ((!claim.gated || repaired) && (!claim.reviewed || retryReview)) {
      claim.reviewed = true;
      const priorReviewState = claim.verificationState;
      const review = await this.review.assess(claim, sessionId, signal);
      if (retryReview && claim.review?.coverage !== 'complete') claim.verificationState = 'failed';
      if (review !== undefined && review !== '') {
        if (this.reviewBlock) {
          claim.priorReviewState = priorReviewState;
          claim.verificationState = 'failed';
          this.recorder.diagnostics?.warn('turn.review.blocked', { steps, sessionId });
          if (retryReview) return 'close';
          this.recorder.user(HarnessTexts.completion('reviewBlocked', { review }), undefined, undefined, true);
          return 'retry';
        }
        // advisory：不阻断、不改变验证状态，但必须留痕。
        this.recorder.diagnostics?.warn('turn.review.advisory', { steps, sessionId });
        this.recorder.system(HarnessTexts.completion('reviewAdvisory', { review }));
      }
    }
    if (claim.gated && !repaired && claim.verification?.previous?.state !== 'failed'
      && !(claim.finalAttemptUsed && claim.verification?.state === 'failed')) {
      claim.verificationState = 'unverified';
      this.recorder.diagnostics?.warn('turn.completion_gate.unverified', { steps, sessionId });
      this.recorder.system(HarnessTexts.completion('unverified', {}));
    }
    return 'close';
  }

  /**
   * 取完成闸门的核验结果（含「何时才该问」的前置条件）。
   *
   * `turn-end` 型闸门只在「本回合可能改过文件」时才问；`status` 型只读已有结论。
   * @param sessionId 会话 id。
   * @returns 失败摘要；不应问、或验证通过/无法验证时为 undefined。
   */
  private async completionDigest(
    claim: CompletionClaim, sessionId: string, signal: AbortSignal | undefined,
  ): Promise<string | undefined> {
    const gate = this.completionGate;
    if (gate === undefined) {
      return undefined;
    }
    const tracked = this.turnDiff;
    const mayHaveChanged =
      (tracked?.changedCount(sessionId) ?? 0) > 0 || (tracked !== undefined && tracked.isValid?.(sessionId) === false);
    if (gate.kind === 'turn-end' && !mayHaveChanged) {
      const issue = await gate.priorIssue?.(sessionId);
      StepCancellation.throwIfCancelled(signal);
      if (issue) {
        claim.verification = { schemaVersion: 1, source: 'turn-end', state: 'not-run', reason: issue };
        if (claim.verificationState !== 'failed') {
          claim.verificationState = issue === 'previous-failure' ? 'failed' : 'unverified';
        }
      }
      return undefined;
    }
    if (gate.assess !== undefined) {
      const prior = claim.verification;
      if (gate.kind === 'turn-end' && prior?.state === 'passed' && prior.commandId
        && prior.revision && prior.before === prior.revision && gate.observeRevision) {
        const revision = await gate.observeRevision(signal);
        StepCancellation.throwIfCancelled(signal);
        if (revision === prior.revision) return undefined;
      }
      const result = await gate.assess(sessionId, signal);
      StepCancellation.throwIfCancelled(signal);
      claim.verification = result.verification;
      return result.blocker;
    }
    const blocker = await gate.verify(sessionId, signal);
    claim.verification = {
      schemaVersion: 1, source: 'legacy',
      state: blocker ? 'failed' : 'not-run', reason: blocker ? 'legacy-blocker' : 'no-current-evidence',
    };
    return blocker;
  }

  /** 只在真实失败且有新版本时预占一次。status 只读写后结果，不能借补测绕过频率与次数限制。 */
  private async recheck(claim: CompletionClaim, sessionId: string, signal?: AbortSignal): Promise<boolean> {
    const gate = this.completionGate;
    const previous = claim.verification;
    if (claim.finalAttemptUsed || previous?.state !== 'failed' || !previous.revision
      || previous.before !== previous.revision || !gate?.assess || !gate.observeRevision) return false;
    StepCancellation.throwIfCancelled(signal);
    const revision = await gate.observeRevision(signal);
    StepCancellation.throwIfCancelled(signal);
    if (!revision || revision === previous.revision) return false;
    claim.finalAttemptUsed = true;
    const result = await gate.assess(sessionId, signal);
    StepCancellation.throwIfCancelled(signal);
    const next = result.verification;
    claim.verification = { ...next, previous };
    const retried = next.commandId === previous.commandId ? next : result.additional;
    if (result.blocker || next.state !== 'passed' || next.before !== revision || next.revision !== revision
      || !next.commandId || !previous.commandId || retried?.commandId !== previous.commandId
      || retried.state !== 'passed' || retried.before !== revision || retried.revision !== revision) return false;
    claim.verificationState = claim.priorGateState ?? 'unverified';
    return true;
  }

  /** 在审查、落盘前置工作之后重读版本。挂起和预算截断不得派发新命令。 */
  public async finalEvidence(claim: CompletionClaim, signal?: AbortSignal): Promise<VerificationSummary | undefined> {
    const result = claim.verification;
    if (!result) return this.completionGate === undefined ? undefined : {
      schemaVersion: 1, state: 'not-run', source: 'none', reason: 'no-current-evidence',
    };
    if (result.state !== 'passed' && result.state !== 'failed') return result;
    if (result.state === 'failed' && !result.revision) return result;
    if (result.revision) {
      const current = await this.completionGate?.observeRevision?.(signal);
      StepCancellation.throwIfCancelled(signal);
      if (current && current === result.revision && result.before === current) return result;
    }
    if (claim.verificationState !== 'failed' || result.state === 'failed') claim.verificationState = 'unverified';
    return { ...result, state: 'stale', reason: 'final-revision-unconfirmed' };
  }

  /**
   * 读取本会话未完成的待办（pending/in_progress）。
   * @param sessionId 会话标识。
   * @returns 未完成项；未注入待办端口时为空。
   */
  private openTodos(sessionId: string): readonly { readonly content: string }[] {
    if (this.todo === undefined) {
      return [];
    }
    return this.todo
      .list(sessionId)
      .filter((item) => item.status === 'pending' || item.status === 'in_progress')
      .map((item) => ({ content: item.content }));
  }

  /**
   * 待办纠偏文案：含决策点时强制要求 `ask_user`，其余维持「继续执行」口径。
   * @param gates 决策点类未完成待办内容。
   * @param others 其余未完成待办内容。
   * @returns 纠偏文本。
   */
  private static todoNudgeText(
    gates: readonly string[],
    others: readonly string[],
  ): string {
    const list = (items: readonly string[]): string => items.map((item) => `- ${item}`).join(`；`);
    if (gates.length === 0) {
      return HarnessTexts.completion('todoNudge', { items: list(others) });
    }
    const othersText =
      others.length === 0 ? `。` : `；其余未完成待办：${String(list(others))}。`;
    return HarnessTexts.completion('todoNudgeGates', {
      gates: list(gates),
      others: othersText,
    });
  }
}
