import type { RouteCapability } from '../../../../contracts/ports/model/capability/routeCapability.ts';

/**
 * 构造适配器时的身份与部署方声明。`provider` 进入矩阵标识；
 * `capabilities` / `maxContextTokens` 是部署方的声明，记为 `declared`，不冒充验证。
 */
export interface ModelAdapterIdentity {
  readonly provider?: string | undefined;
  readonly capabilities?: readonly RouteCapability[] | undefined;
  readonly maxContextTokens?: number | undefined;
}
