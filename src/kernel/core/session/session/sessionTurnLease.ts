
/** 会话回合租约（运行时登记项的聚合侧视图；Session 只持有引用，不解释资源）。 */
export interface SessionTurnLease {
  readonly cancel: unknown;
  readonly persister: unknown;
}
