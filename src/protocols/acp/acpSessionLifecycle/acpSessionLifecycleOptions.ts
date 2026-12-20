import type { AcpAuthentication } from "../acpAuthentication.ts";
import type { AcpSessionUpdate } from "../acpProtocol.ts";
import type { AcpSessionRegistry, AcpSessionState } from "../acpSessionRegistry.ts";

/** 会话生命周期处理器依赖。 */
export interface AcpSessionLifecycleOptions {
  /** 活跃会话表。 */
  readonly registry: AcpSessionRegistry;
  /** 认证状态（requireAuth 门禁）。 */
  readonly auth: AcpAuthentication;
  /** 创建并登记会话运行时（由服务端提供，复用其事件/审批端口装配）。 */
  readonly openSession: (sessionId: string, cwd: string) => Promise<AcpSessionState>;
  /** 推送一条 session/update 通知（由服务端负责关闭位检查）。 */
  readonly sendUpdate: (sessionId: string, update: AcpSessionUpdate) => void;
  /** 收尾某会话挂起的权限请求（close 时按 cancelled 兑现）。 */
  readonly settlePermissions: (permissionIds: readonly number[]) => void;
  /** 带前缀的 ID 生成（阶段3步骤3.4-c3-g，由组合根经 host.ids.next 注入）。 */
  readonly nextId: (prefix?: string) => string;
}
