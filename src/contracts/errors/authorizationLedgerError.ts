/**
 * 授权台账损坏/重复写入（fail-closed）契约错误（阶段3步骤3.2-c）。
 *
 * 实现归契约层，core 的 `StepAuthorizationGate` 只按本类型分派拒绝码，
 * 不再 import receipts 实现里的错误类；receipts 旧路径保留薄 facade 至阶段5退役。
 */
export class AuthorizationLedgerError extends Error {
  public readonly code = 'AUTHORIZATION_LEDGER_INVALID';

  /**
   * @param detail 可读细节。
   */
  public constructor(detail: string) {
    super(detail);
    this.name = 'AuthorizationLedgerError';
  }
}
