/**
 * 授权台账工厂实现（阶段3步骤3.2-c）。
 *
 * 把 `AuthorizationLedger.open/pathFor` 的静态入口包成可注入端口：
 * 组合根装配真实实现，core 只持有 `AuthorizationLedgerFactoryPort`，测试可注入 fake。
 */
import type { AuthorizationLedgerFactoryPort } from '../../../contracts/ports/receipts/authorizationLedgerFactoryPort.ts';
import type { AuthorizationLedgerPort } from '../../../contracts/ports/receipts/authorizationLedgerPort.ts';
import { AuthorizationLedger } from '../authorizationLedger.ts';

export class AuthorizationLedgerFactory implements AuthorizationLedgerFactoryPort {
  public open(workspaceRoot: string, sessionId: string): AuthorizationLedgerPort {
    return AuthorizationLedger.open(AuthorizationLedger.pathFor(workspaceRoot, sessionId));
  }
}
