
/** 授权台账损坏/重复写入（fail-closed）。 */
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
