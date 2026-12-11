import type { AuthorizationProblemCode, AuthorizationToken } from "../../../../contracts/ports/receipts/authorizationToken.ts";

/** 执行前授权结果：成功给令牌；失败给问题码（调用方补配对拒绝结果）。 */
export interface StepAuthorizationResult {
  readonly token?: AuthorizationToken | undefined;
  readonly denialCode?: AuthorizationProblemCode | 'LEDGER_WRITE_FAILED' | undefined;
}
