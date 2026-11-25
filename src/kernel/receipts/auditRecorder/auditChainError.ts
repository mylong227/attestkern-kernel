
/** 审计链断裂（构造期复核失败）；问题码供上层 fail-closed 归类。 */
export class AuditChainError extends Error {
  public readonly code = 'AUDIT_CHAIN_BROKEN';

  /**
   * @param detail 可读细节（哪条记录、期望/实际哈希）。
   */
  public constructor(detail: string) {
    super(detail);
    this.name = 'AuditChainError';
  }
}
