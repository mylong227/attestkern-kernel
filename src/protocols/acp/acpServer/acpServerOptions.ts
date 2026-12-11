import type { AcpAuthenticator } from "../acpAuthenticator.ts";
import type { AcpImplementation, AcpPermissionMode } from "../acpProtocol.ts";
import type { AcpTransport } from "../acpStdioTransport.ts";
import type { AcpSessionFactory } from "../agentAcpSession.ts";

/** AcpServer 依赖。 */
export interface AcpServerOptions {
  /** 传输（stdio / 内存替身）。 */
  readonly transport: AcpTransport;
  /** 会话运行时工厂（CLI 装配真实 Agent）。 */
  readonly sessionFactory: AcpSessionFactory;
  /** 权限策略（缺省 client：写类工具问 Client）。 */
  readonly permissionMode?: AcpPermissionMode;
  /** 权限请求等待上限（毫秒；0 = 不限时）。 */
  readonly permissionTimeoutMs?: number;
  /** 上报给 Client 的实现信息。 */
  readonly agentInfo?: AcpImplementation;
  /** 认证端口（缺省不注入 = 不提供认证方式，authenticate 一律拒绝）。 */
  readonly authenticator?: AcpAuthenticator;
  /** 是否要求先 authenticate 才能创建会话 / 跑 prompt / 列出会话（默认 false，保持兼容）。 */
  readonly requireAuth?: boolean;
}
