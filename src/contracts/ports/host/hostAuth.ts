import type { HostAuthGuard } from './hostAuthGuard.ts';
import type { EnvName } from '../config/envName.ts';

/**
 * 宿主服务端鉴权能力端口（阶段3步骤3.4-c3-f）。
 *
 * 组合根装配真实工厂（委托 kernel 的 `ServerAuthGuard`，含 token 校验与 DNS rebinding 防线），
 * 协议层只认此契约：既拿到守卫实例构造能力，也拿到全仓统一的主板机/绑定安全判定。
 */
export interface HostAuth {
  /** 构造一个守卫实例。 */
  create(
    token?: string | undefined, 
    allowedOrigins?: readonly string[], 
    allowedHosts?: readonly string[]
  ): HostAuthGuard;
  /** 主机名归一（去空白、小写、剥 IPv6 方括号）。 */
  normalizeHost(host: string): string;
  /** 由绑定主机推导允许 Host 白名单。 */
  bindHostAllowList(bindHost: string): readonly string[];
  /** 是否回环主机名。 */
  isLoopback(host: string): boolean;
  /** 非回环绑定必须有令牌，否则 fail-closed。 */
  assertBindSafe(host: string, token?: string | undefined): void;
  /** 生成随机令牌。 */
  generateToken(): string;
  /** 令牌 cookie 头。 */
  cookieHeader(token: string): string;
  /** 令牌环境变量名。 */
  readonly tokenEnv: EnvName;
  /** cookie 名。 */
  readonly cookieName: string;
  /** 默认绑定主机。 */
  readonly defaultHost: string;
}
