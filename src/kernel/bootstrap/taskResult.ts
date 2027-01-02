import type { ModelAttemptRecord } from '../../contracts/ports/model/modelAttemptRecord.ts';
import type { ModelUsageSummary } from '../../contracts/ports/model/modelUsageSummary.ts';
import type { AgentResult } from '../../contracts/ports/runtime/agent/agentResult.ts';
import type { VerificationPlan } from '../../contracts/ports/runtime/completionGate/verificationPlan.ts';
import { ErrorCode } from '../../contracts/errors/attestError.ts';
import { Shape } from '../../foundation/shape/shape.ts';
import { WriteOwnership } from '../../foundation/writeOwnership.ts';
import { SecretRedactor } from '../../foundation/secretRedactor.ts';
import type { AttestTaskResult } from './attestKernelTypes/attestTaskResult.ts';
import { DeliveryReport } from './deliveryReport.ts';
import type { TaskError } from './taskError.ts';

/** 只投影本轮执行事实。没有写入范围或交付约定的问答不授予工程交付资格。 */
export class TaskResult {
  public constructor(private readonly scope: {
    readonly requireAudit: boolean;
    readonly mock: boolean;
    plan(paths: readonly string[]): VerificationPlan;
    revision(): Promise<string | undefined>;
    /** 读取当前费用读数（EX-02）：按模型汇总、价目表版本与费用轨迹；未配预算为 undefined。 */
    usage?(): {
      readonly byModel?: readonly ModelUsageSummary[];
      readonly priceVersion?: string;
      readonly attempts?: readonly ModelAttemptRecord[];
    } | undefined;
  }) {}

  public async project(result: AgentResult, failure?: TaskError): Promise<AttestTaskResult> {
    const { verification, review } = result;
    const changes = this.changes(result);
    const engineering = !!(changes?.length || review?.required || review?.patchId
      || (verification && verification.state !== 'not-run'));
    const current = engineering && !failure && result.stopReason === 'converged'
      && verification?.state === 'passed' && changes?.length
      ? await this.observe(changes) : {};
    const report = DeliveryReport.of(result, {
      verification: engineering, review: engineering,
      ...(current.plan && { plan: current.plan }),
      task: {
        requireAudit: this.scope.requireAudit, mock: this.scope.mock,
        ...(current.revision && { revision: current.revision }),
        ...(failure && { failure: failure.reason ?? failure.code }),
      },
    });
    const status = this.status(result, report.reasons, failure);
    const error = this.error(result, report.reasons, failure);
    const usage = this.scope.usage?.();
    return this.snapshot(result, {
      status, deliverable: engineering ? report.deliverable : null,
      reasons: Object.freeze(report.reasons),
      persistence: report.persisted === null ? 'unknown' : report.persisted ? 'committed' : 'failed',
      usage: Object.freeze({
        tokens: result.usageTokens ?? null,
        ...(usage?.byModel?.length ? { byModel: usage.byModel } : {}),
        ...(usage?.priceVersion !== undefined ? { priceVersion: usage.priceVersion } : {}),
        ...(usage?.attempts?.length ? { attempts: usage.attempts } : {}),
      }),
      ...(error && { error: Object.freeze(error) }),
    });
  }

  /** 恢复会话时只读最新回合边界，不能回退到上一轮通过的计划。 */
  private changes(result: AgentResult): readonly string[] | undefined {
    const boundary = result.events.findLast(event => event.type === 'turn_verification'
      || event.type === 'user' || event.type === 'turn_resumed');
    if (boundary?.type !== 'turn_verification' || boundary.sessionId !== result.sessionId) return undefined;
    const data = boundary.payload;
    if (!Shape.isObject(data) || data['schemaVersion'] !== 1 || !WriteOwnership.valid(data['changes'])) return undefined;
    if (result.stopReason === 'converged' && (data['phase'] !== 'returned' || data['stopReason'] !== 'converged')) {
      return undefined;
    }
    return data['changes'].map(change => change.path);
  }

  private async observe(paths: readonly string[]): Promise<{ plan?: VerificationPlan; revision?: string }> {
    try {
      const revision = await this.scope.revision();
      return { plan: this.scope.plan(paths), ...(revision && { revision }) };
    } catch {
      // 无法确认当前工作树时由交付报告拒绝，不重做本轮动作。
      return {};
    }
  }

  private status(result: AgentResult, reasons: readonly string[], failure?: TaskError): AttestTaskResult['status'] {
    if (result.pendingEffects?.length) return 'needs_reconciliation';
    if (result.interrupted || result.pendingRequests?.length) return 'waiting';
    if (failure?.code === ErrorCode.CANCELLED || result.verification?.state === 'cancelled') return 'cancelled';
    if (failure || result.persisted !== true || result.aborted || result.truncated
      || (result.stopReason && result.stopReason !== 'converged') || reasons.includes('audit-unconfirmed')
      || reasons.includes('verification-denied') || reasons.includes('blocking-findings')
      || result.verificationState === 'failed' || result.verification?.state === 'failed') return 'failed';
    return 'completed';
  }

  private error(result: AgentResult, reasons: readonly string[], failure?: TaskError): AttestTaskResult['error'] {
    const diagnostic = (code: NonNullable<AttestTaskResult['error']>['code'], message: string) =>
      ({ code, message, nextAction: 'inspect_session', retryable: false } as const);
    if (failure) return Object.defineProperty(diagnostic(failure.code, failure.message), 'cause', { value: failure.cause });
    if (result.persisted !== true) return diagnostic(ErrorCode.TURN_NOT_SAVED, '请核对会话保存结果');
    if (reasons.includes('audit-unconfirmed')) return diagnostic(ErrorCode.VERIFICATION_FAILED, '强制签证未确认');
    if (reasons.includes('verification-denied')) return diagnostic(ErrorCode.PERMISSION_DENIED, '验证未获授权');
    if (result.verification?.state === 'cancelled') return diagnostic(ErrorCode.CANCELLED, '验证已取消');
    if (result.stopReason && ['token_budget', 'usd_budget', 'cost_envelope'].includes(result.stopReason)) {
      return diagnostic(ErrorCode.BUDGET_EXCEEDED, '执行预算已耗尽');
    }
    if (result.truncated || result.aborted || (result.stopReason && !['converged', 'approval_suspended'].includes(result.stopReason))) {
      return diagnostic(ErrorCode.LIMIT_EXCEEDED, '执行未收敛，请检查停止原因');
    }
    if (result.verificationState === 'failed' || result.verification?.state === 'failed' || reasons.includes('blocking-findings')) {
      return diagnostic(ErrorCode.VERIFICATION_FAILED, '必要验证未通过');
    }
    return undefined;
  }

  private snapshot(result: AgentResult, fields: Omit<AttestTaskResult, keyof AgentResult>): AttestTaskResult {
    const { events, pendingRequests, pendingEffects, persistenceError, certificateError, finalText, ...facts } = result;
    const requests = pendingRequests?.map(({ requestId, kind, toolName, createdAtMs, payloadDigest, target, resumeToken }) => {
      const item = { requestId, kind, toolName, createdAtMs, payloadDigest, target: SecretRedactor.redactText(target), resumeToken };
      return Object.freeze(Object.defineProperties(item, {
        target: { enumerable: false }, resumeToken: { enumerable: false },
      }));
    });
    const metadata = events.map(({ id, timestamp, sessionId, type, seq }) =>
      Object.freeze({ id, timestamp, sessionId, type, ...(seq !== undefined && { seq }), payload: undefined }));
    const copy = structuredClone(facts);
    this.freezeEvidence(copy.verification);
    this.freezeEvidence(copy.review);
    const snapshot = {
      ...copy, ...fields, finalText: finalText === undefined ? undefined : SecretRedactor.redactText(finalText),
      ...(requests && { pendingRequests: Object.freeze(requests) }),
      ...(pendingEffects && { pendingEffects: Object.freeze(pendingEffects.map(effect => Object.freeze({ ...effect }))) }),
      ...(persistenceError !== undefined && { persistenceError: '会话保存失败，请核对已提交记录' }),
      ...(certificateError !== undefined && { certificateError: '签证失败，请核对审计记录' }),
      events: Object.freeze(metadata),
    };
    Object.defineProperty(snapshot, 'events', { enumerable: false });
    return Object.freeze(snapshot);
  }

  /** 只冻结已复制的证据树，避免修改宿主端口持有的对象。 */
  private freezeEvidence(value: unknown): void {
    if (!value || typeof value !== 'object' || Object.isFrozen(value)) return;
    Object.freeze(value);
    for (const child of Object.values(value)) this.freezeEvidence(child);
  }
}
