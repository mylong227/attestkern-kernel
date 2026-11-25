
/** 消费失败问题码。 */
export type AuthorizationProblemCode =
  | 'UNKNOWN'
  | 'REUSED'
  | 'EXPIRED'
  | 'NOT_YET_VALID'
  | 'REQUEST_MISMATCH'
  | 'SNAPSHOT_MISMATCH';
