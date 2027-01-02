import { createHash, randomBytes } from 'node:crypto';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';
import type { PendingRequest } from '../../contracts/ports/runtime/agent/pendingRequest.ts';
import type { ResumeCommand } from '../../contracts/ports/runtime/agent/resumeCommand.ts';
import type { ToolIntent } from '../../contracts/ports/security/toolIntent/toolIntent.ts';
import { ApprovalSummaries } from './approvalSummaries.ts';

/** 统一构造 approval/question/escalation/task_input 的摘要、令牌与恢复校验。 */
export class PendingRequestFactory {
  /** 纯静态类：禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。 */
  /* v8 ignore next */
  private constructor() {}

  /** 稳定入参摘要，顶层键排序。@param args 工具入参。@returns SHA256 hex。 */
  public static digestOf(args: Record<string, unknown> | undefined): string {
    const keys = Object.keys(args ?? {}).sort();
    const canonical = keys
      .map((key) => `${key}=${JSON.stringify(args?.[key] ?? null)}`)
      .join('&');
    return createHash('sha256').update(canonical).digest('hex');
  }

  /** 生成挂起令牌。@returns 随机 hex 令牌。 */
  public static newResumeToken(): string {
    return randomBytes(16).toString('hex');
  }

  /** 构造待处理项。@param input 调用字段与来源类别。@returns 带摘要、令牌的挂起项。 */
  public static approval(input: {
    readonly requestId: string;
    readonly toolName: string;
    readonly target: string;
    readonly args: Record<string, unknown> | undefined;
    readonly kind?: import('../../contracts/ports/runtime/agent/pendingRequestKind.ts').PendingRequestKind;
    readonly continuation?: Readonly<Record<string, unknown>>;
    /** 已分类的工具意图（SA-02）：提供时挂起项携带统一审批摘要。 */
    readonly intent?: ToolIntent | undefined;
    /** 挂起有效期毫秒时刻（SA-02）：提供时恢复入口逾期拒绝。 */
    readonly expiresAtMs?: number | undefined;
  }): PendingRequest {
    return {
      requestId: input.requestId,
      ...(input.continuation === undefined ? {} : { continuation: input.continuation }),
      kind: input.kind ?? 'approval',
      toolName: input.toolName,
      target: input.target,
      payloadDigest: PendingRequestFactory.digestOf(input.args),
      createdAtMs: Date.now(),
      resumeToken: PendingRequestFactory.newResumeToken(),
      ...(input.intent === undefined ? {} : { summary: ApprovalSummaries.of(input.intent, input.target) }),
      ...(input.expiresAtMs === undefined ? {} : { expiresAtMs: input.expiresAtMs }),
    };
  }

  /** 校验令牌与动作参数。@param pending 挂起项。@param command 恢复命令。 */
  public static assertResumeMatches(pending: Pick<PendingRequest, 'requestId' | 'resumeToken'> & Partial<Pick<PendingRequest, 'kind'>>, command: ResumeCommand): void {
    if (command.resumeToken !== pending.resumeToken) {
      throw new AttestError(ErrorCode.RESUME_INVALID, 'resumeToken 不符：恢复命令可能伪造或针对旧挂起现场');
    }
    const actions: Readonly<Record<PendingRequest['kind'], readonly ResumeCommand['action'][]>> = {
      approval: ['approve', 'deny', 'override'], escalation: ['approve', 'deny', 'override'],
      question: ['deny', 'override'], task_input: ['deny', 'override'],
    };
    if (command.requestId !== pending.requestId || !actions[pending.kind ?? 'approval']?.includes(command.action)) {
      throw new AttestError(ErrorCode.RESUME_INVALID, `恢复动作与挂起请求不匹配（requestId=${pending.requestId}, kind=${pending.kind}）`);
    }
    if (command.action === 'override' && (command.overrideArgs === undefined || Object.keys(command.overrideArgs).length === 0)) {
      throw new AttestError(ErrorCode.RESUME_INVALID, `override 恢复必须携带 overrideArgs（requestId=${pending.requestId}）`);
    }
    if (command.action !== 'override' && command.overrideArgs !== undefined) {
      throw new AttestError(ErrorCode.RESUME_INVALID, `非 override 恢复不得携带 overrideArgs（requestId=${pending.requestId}）`);
    }
  }
}
