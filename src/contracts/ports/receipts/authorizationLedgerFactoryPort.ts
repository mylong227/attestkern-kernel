/**
 * 授权台账工厂端口（阶段3步骤3.2-c）。
 *
 * 为什么是工厂而非单例：台账归属每个会话（路径按 workspaceRoot + sessionId 分隔），
 * 且 `Agent` 直构/组合根装配需要可替换实现。core 只认端口，不 import 实现。
 */
import type { AuthorizationLedgerPort } from './authorizationLedgerPort.ts';

export interface AuthorizationLedgerFactoryPort {
  /**
   * 打开（或创建）会话级授权台账。
   * @param workspaceRoot 工作区根。
   * @param sessionId 会话 ID。
   * @returns 已重放既有条目的台账端口。
   */
  open(workspaceRoot: string, sessionId: string): AuthorizationLedgerPort;
}
