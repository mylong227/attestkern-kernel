/**
 * 单次授权签发请求（阶段3步骤3.2-c）。
 *
 * 从 receipts 实现搬入契约层：core 只认端口与请求类型，不 import `AuthorizationLedger` 实现。
 * 字段与语义逐字保留，避免改变既有 fail-closed 判定。
 */
export interface AuthorizationIssueRequest {
  readonly decisionId: string;
  readonly requestDigest: string;
  readonly policySnapshotHash: string;
  /** 有效期秒（缺省 60）。 */
  readonly ttlSeconds?: number | undefined;
  /** 签发时钟（测试注入）。 */
  readonly now?: Date | undefined;
}
