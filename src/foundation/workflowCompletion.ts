/** 阶段3步骤3.4-c3-a：工作流完成判定（纯判定，零运行时依赖）归位 foundation。 */
import { CompletionEvidence } from './completionEvidence.ts';
import { VerificationScope } from './verificationScope.ts';
import type { CompletionStatus } from './completionStatus.ts';

/**
 * 回合、协议与工作流共用的完成判定。
 *
 * 从 `WorkflowStepResults` 抽出是为了让协议层（A2A 状态映射 / ACP 恢复原因）直接取用
 * 同一口径，而不必穿透 kernel 支撑面；纯判定不碰 I/O/env/时钟/业务实现。
 */
export class WorkflowCompletion {
  /** 未保存的挂起现场不可承诺能够恢复。 */
  public static recoveryReason(out: Pick<CompletionStatus, 'interrupted' | 'persisted'>): string | undefined {
    if (out.persisted === false) return '会话未保存，请先核对执行结果';
    return out.interrupted ? '会话已挂起，等待宿主裁决' : undefined;
  }

  /** 回合、协议与工作流统一判定是否可作为完成结果。 */
  public static isIncomplete(out: CompletionStatus): boolean {
    return this.reasons(out).length > 0;
  }

  public static stateOf<T extends CompletionStatus>(result: T): T['verificationState'] | 'failed' | 'unverified' {
    const reasons = this.reasons(result);
    if (result.verificationState === 'failed' || reasons.some(item => item.code === 20)) return 'failed';
    if (result.aborted || result.truncated) return result.verificationState;
    return reasons.length ? 'unverified' : result.verificationState;
  }

  public static reasons(
    result: CompletionStatus,
    requirements: { readonly verification?: boolean; readonly review?: boolean } = {},
    requireSave = false,
  ) {
    const reasons: Array<{ readonly code: 10 | 20 | 30 | 40 | 50; readonly reason: string }> = [];
    const { verification, review, verificationState } = result;
    const mustReview = review?.required || requirements.review;
    if (result.persisted !== true && (requireSave || 'persisted' in result || 'sessionId' in result)) {
      reasons.push({ code: 50, reason: result.persisted === false ? 'not-saved' : 'persistence-unknown' });
    }
    if (result.interrupted || result.pendingRequests?.length || result.pendingEffects?.length) {
      reasons.push({ code: 40, reason: 'suspended' });
    }
    if (result.aborted || verification?.state === 'cancelled') reasons.push({ code: 40, reason: 'stopped' });
    if (verification?.reason === 'denied') reasons.push({ code: 30, reason: 'verification-denied' });
    if (verification?.state === 'failed') reasons.push({ code: 20, reason: 'tests-failed' });
    if (mustReview && review?.blocking && review.coverage === 'complete') {
      reasons.push({ code: 20, reason: 'blocking-findings' });
    }
    if (verificationState === 'failed' && !reasons.some(reason => reason.code === 20)) {
      reasons.push({ code: 20, reason: 'gate-failed' });
    }
    if (verification?.state === 'stale') reasons.push({ code: 10, reason: 'verification-stale' });
    if (result.truncated) reasons.push({ code: 10, reason: 'truncated' });
    const incompatible = verification !== undefined && !CompletionEvidence.canDistribute(verification, 2);
    const detached = verification?.schemaVersion === 2 && (verification.state !== 'passed' || !review?.coverageId
      || verification.coverageId !== review.coverageId || verification.revision !== review.revision
      || !CompletionEvidence.reviewed(review) || review.blocking !== 0);
    const differentFiles = review?.coverageId && verification?.state === 'passed'
      && verification.coverageId !== review.coverageId;
    if (incompatible || detached || differentFiles || (requirements.verification && verification?.state !== 'passed')) {
      reasons.push({ code: 10, reason: 'verification-required' });
    }
    if (mustReview && !WorkflowCompletion.reviewed(result)) reasons.push({ code: 10, reason: 'review-required' });
    if (verificationState === 'unverified') reasons.push({ code: 10, reason: 'unverified' });
    return reasons;
  }

  private static reviewed(result: CompletionStatus): boolean {
    const { verification, review } = result;
    if (CompletionEvidence.noChanges(review)) {
      return verification?.state !== 'passed' || verification.coverageId === VerificationScope.paths([]);
    }
    if (!CompletionEvidence.reviewed(review) || review?.blocking !== 0) return false;
    return verification?.state !== 'passed' || verification.revision === review.revision;
  }
}
