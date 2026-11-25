
/** 心跳记录：证明会话在持续写审计流（AAT heartbeat）。 */
export interface AuditHeartbeatRecord {
  readonly kind: 'heartbeat';
  readonly at: string;
}
