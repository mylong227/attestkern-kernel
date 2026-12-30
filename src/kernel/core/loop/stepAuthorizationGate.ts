import type { AuditDecisionResult } from '../../../contracts/ports/receipts/auditRecord.ts';
import type { ToolCall } from '../../../contracts/ports/tool/tool/toolCall.ts';
import type { AuthorizationLedgerPort } from '../../../contracts/ports/receipts/authorizationLedgerPort.ts';
import { AuthorizationLedgerError } from '../../../contracts/errors/authorizationLedgerError.ts';
import type { StepAuthorizationResult } from "./stepAuthorizationGate/stepAuthorizationResult.ts";
export type { StepAuthorizationResult } from "./stepAuthorizationGate/stepAuthorizationResult.ts";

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
  public constructor(private readonly ledger: AuthorizationLedgerPort | undefined) {}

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
    if (!policySnapshotHash.trim()) return { denialCode: 'SNAPSHOT_MISMATCH' };
    // 签发失败（重复 decisionId 重签 / 台账写失败）同样 fail-closed：给调用方
    // 类型化拒绝码而不是裸抛——同 callId 二次签发正是单次授权语义要拦的路径。
    let token;
    try {
      token = this.ledger.issue({
        decisionId: `dec:${call.id}`,
        requestDigest,
        policySnapshotHash,
      });
    } catch (err) {
      // R4/p11-2：签发失败要分派原因。`duplicate authorization` = 该 callId 已被**历史**
      // 签发占用（合成 id 撞车 / 同一 runtime 重放），处置是「让 id 生成域更宽」；
      // 其余（落盘/锁）才是台账写失败。两者混成一个码会把运维带向错误方向。
      return {
        denialCode: err instanceof AuthorizationLedgerError && /duplicate authorization/u.test(err.message)
          ? 'DUPLICATE_AUTHORIZATION'
          : 'LEDGER_WRITE_FAILED',
      };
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
