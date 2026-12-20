import type { HostAuthRequest } from './hostAuthRequest.ts';

/**
 * 服务端鉴权守卫实例（阶段3步骤3.4-c3-f）。
 *
 * 由 {@link HostAuth.create} 构造，持有本服务的令牌与白名单。协议层只认此契约，
 * 不 import kernel 的 `ServerAuthGuard` 实现。
 */
export interface HostAuthGuard {
  /** 是否启用鉴权。 */
  readonly enabled: boolean;
  /** 校验请求是否持有合法令牌。 */
  verify(request: HostAuthRequest, allowQueryToken?: boolean): boolean;
}
