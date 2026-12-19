/**
 * 单次授权台账端口（阶段3步骤3.2-c）。
 *
 * core 只依赖本端口完成 issue/consume：签发前查重、执行前 atomically 消费、重启后拒绝复用。
 * 跨进程文件锁、JSONL 追加与重放都留在 receipts 实现里，端口不暴露 I/O 细节。
 */
import type { AuthorizationIssueRequest } from './authorizationIssueRequest.ts';
import type {
  AuthorizationToken,
  AuthorizationVerdict,
} from './authorizationToken.ts';

export interface AuthorizationLedgerPort {
  /**
   * 签发令牌。
   * @param request 决策/请求摘要/策略快照。
   * @returns 不可变令牌。
   * @throws AuthorizationLedgerError 同一 decisionId 重复签发或落盘失败。
   */
  issue(request: AuthorizationIssueRequest): AuthorizationToken;
  /**
   * 执行前消费令牌（同令牌不可复用）。
   * @param authorizationId 令牌 ID。
   * @param requestDigest 本次请求摘要。
   * @param policySnapshotHash 当前策略快照哈希。
   * @param now 校验时钟（测试注入）。
   * @returns 结论；失败不写 usedAt。
   */
  consume(
    authorizationId: string,
    requestDigest: string,
    policySnapshotHash: string,
    now?: Date | undefined,
  ): AuthorizationVerdict;
}
