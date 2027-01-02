import type { ROUTE_CAPABILITIES } from '../../../../contracts/ports/model/routerEntry.ts';

/**
 * 路由条目 `capabilities` 的取值：部署方声明的请求能力。
 * 声明会记为能力矩阵里的 `declared` 格，不冒充验证。
 */
export type RouteCapability = (typeof ROUTE_CAPABILITIES)[number];
