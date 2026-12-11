import type { AcpImplementation, AcpPermissionMode } from "../acpProtocol.ts";
import type { AcpTransport } from "../acpStdioTransport.ts";
import type { AcpSessionFactory } from "../agentAcpSession.ts";

/** 归一化后的服务端依赖（缺省值在构造期一次填好，避免每个方法都做 `??`）。 */
export interface NormalizedAcpServerOptions {
  /** 传输。 */
  readonly transport: AcpTransport;
  /** 会话工厂。 */
  readonly sessionFactory: AcpSessionFactory;
  /** 权限策略。 */
  readonly permissionMode: AcpPermissionMode;
  /** 权限等待上限（毫秒）。 */
  readonly permissionTimeoutMs: number;
  /** 实现信息。 */
  readonly agentInfo: AcpImplementation;
}
