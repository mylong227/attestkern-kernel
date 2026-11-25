
/** 签发请求。 */
export interface AuthorizationIssueRequest {
  readonly decisionId: string;
  readonly requestDigest: string;
  readonly policySnapshotHash: string;
  /** 有效期秒（缺省 60）。 */
  readonly ttlSeconds?: number | undefined;
  /** 签发时钟（测试注入）。 */
  readonly now?: Date | undefined;
}
