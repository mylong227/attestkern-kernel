import { ErrorMessage } from '../../util/errorMessage.ts';
import type { CompletionGate, VerificationState } from '../../../contracts/ports/runtime/completionGate.ts';
import type { ReviewPort } from '../../../contracts/ports/tool/review.ts';
import type { TurnDiffTrackerPort } from '../../../contracts/ports/runtime/turnDiffTracker.ts';
import type { TodoPort } from '../../../contracts/ports/runtime/todo.ts';
import type { SessionRecorder } from '../sessionRecorder.ts';
import { EvidenceLedger } from '../evidenceLedger.ts';
import { TurnFailureLedger, sharedTurnFailureLedger } from '../turnFailureLedger.ts';
import { log } from '../../util/logger.ts';

/** 本回合的完成判定状态（就地更新，供闸门/reviewer/待办共用）。 */
export interface CompletionClaim {
  /** 完成闸门是否已用过（有界：每回合至多一次）。 */
  gated: boolean;
  /** 独立审查是否已用过（有界：每回合至多一次）。 */
  reviewed: boolean;
  /** 本回合的验证状态；`unverified` 不得读成通过。 */
  verificationState: VerificationState;
}

/** 完成判定结果。 */
export type CompletionAction = 'retry' | 'nudge' | 'done';

/** 完成判定器装配项。 */
export interface TurnCompletionJudgeOptions {
  /** 会话记录器（回灌/纠偏事件出口）。 */
  readonly recorder: SessionRecorder;
  /** 完成闸门（可选）：模型声明完成时核验最近一次自验证。 */
  readonly completionGate?: CompletionGate | undefined;
  /** 回合级变更追踪器（可选）：判断本回合是否可能改过文件。 */
  readonly turnDiff?: TurnDiffTrackerPort | undefined;
  /** 独立审查端口（可选）。 */
  readonly reviewer?: ReviewPort | undefined;
  /** reviewer 的 blocker/major 是否阻断（默认 false = advisory）。 */
  readonly reviewBlock?: boolean | undefined;
  /** 待办端口（可选）：未完成时注入一次纠偏。 */
  readonly todo?: TodoPort | undefined;
  /** 验证失败签名台账（缺省取跨回合共享单例）。 */
  readonly failureLedger?: TurnFailureLedger | undefined;
}

/** 「等待用户确认/决策」类待办的识别口径（必须出现用户维度，避免误伤技术等待）。 */
const USER_DECISION_GATE =
  /等(待|着)?用户.{0,8}(确认|决策|拍板|定夺|选择)|需要用户.{0,4}(确认|决策|拍板|定夺|选择)/u;

/**
 * 回合完成判定器：模型声明完成后，按「证据下限 → 完成闸门 → 独立审查 → 未完成待办」
 * 决定继续、纠偏还是收尾。
 *
 * 从 `TurnRunner` 按职责缝抽出：主循环只负责步进与终止，本类负责「这一次声明算不算完成」。
 * 有界性不变：闸门与 reviewer 每回合至多各跑一次；二次宣告只能放行并如实记 `unverified`。
 */
export class TurnCompletionJudge {
  /** 会话记录器。 */
  private readonly recorder: SessionRecorder;
  /** 完成闸门（可选）。 */
  private readonly completionGate: CompletionGate | undefined;
  /** 变更追踪器（可选）。 */
  private readonly turnDiff: TurnDiffTrackerPort | undefined;
  /** 独立审查端口（可选）。 */
  private readonly reviewer: ReviewPort | undefined;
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
    this.reviewer = options.reviewer;
    this.reviewBlock = options.reviewBlock === true;
    this.todo = options.todo;
    this.failureLedger = options.failureLedger ?? sharedTurnFailureLedger;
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
  ): Promise<CompletionAction> {
    if ((await this.handleClaim(claim, sessionId, steps)) === 'retry') {
      return 'retry';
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
  ): Promise<'retry' | 'close'> {
    // VER-02：证据账本下限——有工具调用但全部失败时，不允许“通过”完成。
    if (
      !claim.gated &&
      !EvidenceLedger.hasCompletionEvidence(this.recorder.eventsSinceTurnStart())
    ) {
      claim.verificationState = 'unverified';
      log.warn('turn.evidence.missing', { steps, sessionId });
    }
    const digest = claim.gated ? undefined : await this.completionDigest(sessionId);
    if (digest !== undefined && digest !== '') {
      // U2-2 VRR-Stop：与上一轮完全相同的失败签名说明 verify-repair 在原地打转，
      // 停止注入「再修」并如实记 failed；不同签名才允许下一轮。
      const signature = this.failureLedger.signatureOf(digest) ?? '';
      if (signature !== '' && this.failureLedger.sameAsLast(sessionId, signature)) {
        claim.gated = true;
        claim.verificationState = 'failed';
        log.warn('turn.completion_gate.vrr_stop', { steps, sessionId });
        this.recorder.system(
          '【完成闸门/VRR-Stop】本回合核验再次失败，且失败签名与上一轮**完全相同**：\n' +
            `${digest}\n` +
            '停止重复回灌「再修」（继续原地重试大概率无边际增益）。' +
            '本回合如实记为「核验未通过」；若确有新修复思路，请在下一回合换一个方向，而不是重复同一动作。',
        );
        return 'close';
      }
      this.failureLedger.record(sessionId, signature);
      claim.gated = true;
      claim.verificationState = 'failed';
      log.warn('turn.completion_gate.blocked', { steps, sessionId });
      this.recorder.user(
        '【完成闸门】你已声明完成，但本回合对源码的改动**验证未通过**：\n' +
          `${digest}\n` +
          '请先修好它再收尾；若你判断该失败与本次改动无关（例如环境缺失/既有失败），' +
          '请在结论里**逐条说明**是哪一条、依据是什么。',
      );
      return 'retry';
    }
    // VER-06：reviewer 存在即跑一次；reviewBlock 只决定阻断还是 advisory。
    if (!claim.gated && !claim.reviewed && this.reviewer !== undefined) {
      claim.reviewed = true;
      const review = await this.reviewDigest();
      if (review !== undefined && review !== '') {
        if (this.reviewBlock) {
          claim.verificationState = 'failed';
          log.warn('turn.review.blocked', { steps, sessionId });
          this.recorder.user(
            '【独立审查】你已声明完成，但干净上下文 reviewer 报出 blocker/major 问题：\n' +
              `${review}\n` +
              '请先修好它再收尾；若你判断其中某条不成立，请在结论里逐条给出反证（文件/行/测试）。',
          );
          return 'retry';
        }
        // advisory：不阻断、不改变验证状态，但必须留痕。
        log.warn('turn.review.advisory', { steps, sessionId });
        this.recorder.system(
          '【独立审查/advisory】完成声明时 reviewer 报出 blocker/major（未阻断，仅提示）：\n' +
            review,
        );
      }
    }
    if (claim.gated) {
      claim.verificationState = 'unverified';
      log.warn('turn.completion_gate.unverified', { steps, sessionId });
      this.recorder.system(
        '【完成闸门】本回合以「未验证」状态收尾：验证曾失败一次、失败摘要已回灌，' +
          '但模型二次宣告完成时**未再核验**。请勿把本回合的"已完成"当作已验证事实。',
      );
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
  private async completionDigest(sessionId: string): Promise<string | undefined> {
    const gate = this.completionGate;
    if (gate === undefined) {
      return undefined;
    }
    const tracked = this.turnDiff;
    const mayHaveChanged =
      (tracked?.changedCount ?? 0) > 0 || (tracked !== undefined && tracked.isValid === false);
    if (gate.kind === 'turn-end' && !mayHaveChanged) {
      return undefined;
    }
    return await gate.verify(sessionId);
  }

  /**
   * 对当前回合 diff 跑一次独立审查（VER-06）。
   * @returns 阻断级问题摘要；无 diff / 无阻断 / 审查失败时为 undefined。
   */
  private async reviewDigest(): Promise<string | undefined> {
    if (this.reviewer === undefined) return undefined;
    const diff = this.turnDiff?.getUnifiedDiff();
    if (diff === undefined || diff.trim() === '') return undefined;
    try {
      const report = await this.reviewer.review({
        diff,
        goal: this.recorder.lastUserText() ?? '完成当前任务',
      });
      const blocking = report.findings.filter(
        (finding) => finding.severity === 'blocker' || finding.severity === 'major',
      );
      if (!report.ok || blocking.length === 0) return undefined;
      return blocking
        .map(
          (finding) =>
            `- [${finding.severity}] ${finding.file}${
              finding.line === undefined ? '' : `:${String(finding.line)}`
            } — ${finding.issue}\n  证据：${finding.evidence}`,
        )
        .join('\n');
    } catch (error) {
      log.warn('turn.review.failed', { error: ErrorMessage.of(error) });
      return undefined;
    }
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
    const list = (items: readonly string[]): string => items.map((item) => `- ${item}`).join('；');
    if (gates.length === 0) {
      return (
        '【待办未完成】以下待办仍是 pending/in_progress：' +
        list(others) +
        '。请继续执行并更新 `todo_write`；若确实无法完成，明确说明阻塞点，不要宣告完成。'
      );
    }
    return (
      '【待办未完成·用户决策点】推进到「等待用户确认/决策」类步骤时，必须调用 `ask_user` ' +
      '把决策点抛成结构化问题（带选项与推荐项），等答案作为工具结果回灌后继续——' +
      '不得用一句文本叙述代替提问后结束回合干等，也不得默默按自己的默认建议推进；' +
      '若你判断决策点并不阻塞其余步骤，可把该待办改写为「按默认建议执行」并说明依据，再推进其余步骤。' +
      '决策点待办：' +
      list(gates) +
      (others.length === 0 ? '。' : '；其余未完成待办：' + list(others) + '。')
    );
  }
}
