import type { AuthorizationLedger } from '../../receipts/authorizationLedger.ts';
import type {
  AuthorizationProblemCode,
  AuthorizationToken,
} from '../../../contracts/ports/receipts/authorizationToken.ts';
import type { AuditDecisionResult } from '../../../contracts/ports/receipts/auditRecord.ts';
import type { ToolCall } from '../../../contracts/ports/tool/tool.ts';

/** 执行前授权结果：成功给令牌；失败给问题码（调用方补配对拒绝结果）。 */
export interface StepAuthorizationResult {
  readonly token?: AuthorizationToken | undefined;
  readonly denialCode?: AuthorizationProblemCode | 'LEDGER_WRITE_FAILED' | undefined;
}

/**
 * 单次授权执行器（AAT §6.4）：门禁 allow 时签发令牌，执行前 consume。
 *
 * 从 `StepToolExecutor` 抽出（上帝类预算）：主执行器只拿「令牌/拒绝码」，
 * 台账的 issue/consume/持久化细节收在本类。
 */
export class StepAuthorizationGate {
  /**
   * @param ledger 授权台账（未启用时 undefined ⇒ 恒放行）。
   */
  public constructor(private readonly ledger: AuthorizationLedger | undefined) {}

  /**
   * 门禁 allow 时签发并消费令牌。
   * @param call 工具调用。
   * @param requestDigest 请求摘要。
   * @param decision 门禁结果。
   * @param policySnapshotHash 当前策略快照哈希。
   * @returns 令牌或拒绝码；deny/unavailable 时无令牌无拒绝码（由门禁路径处理）。
   */
  public authorize(
    call: ToolCall,
    requestDigest: string,
    decision: AuditDecisionResult,
    policySnapshotHash: string,
  ): StepAuthorizationResult {
    if (decision !== 'allow' || this.ledger === undefined) return {};
    // 签发失败（重复 decisionId 重签 / 台账写失败）同样 fail-closed：给调用方
    // 类型化拒绝码而不是裸抛——同 callId 二次签发正是单次授权语义要拦的路径。
    let token;
    try {
      token = this.ledger.issue({
        decisionId: `dec:${call.id}`,
        requestDigest,
        policySnapshotHash,
      });
    } catch {
      return { denialCode: 'LEDGER_WRITE_FAILED' };
    }
    try {
      const verdict = this.ledger.consume(
        token.authorizationId,
        requestDigest,
        policySnapshotHash,
      );
      return verdict.ok
        ? { token }
        : { denialCode: verdict.code ?? 'UNKNOWN' };
    } catch {
      return { denialCode: 'LEDGER_WRITE_FAILED' };
    }
  }
}
