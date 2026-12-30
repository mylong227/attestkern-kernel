import type { ModelPort } from './model.ts';
import type { RoutePrice } from './routePrice.ts';

/** 经部署方确认的请求能力。流式能力另按实际适配器判定。 */
export const ROUTE_CAPABILITIES = ['tools', 'json-object', 'json-schema', 'images', 'files'] as const;

/** 路由条目：一个底层模型适配器 + 其标识与定价。 */
export interface RouterEntry {
  /** 底层模型适配器（真正执行 generate/stream 的对象）。 */
  readonly adapter: ModelPort;
  /** 该 entry 的模型标识（记账与日志按键）。 */
  readonly model: string;
  /** 未声明的能力不可用于需要该能力的请求。 */
  readonly capabilities?: readonly (typeof ROUTE_CAPABILITIES)[number][] | undefined;
  /** 每百万 token 的输入/输出单价（USD，统一 {@link RoutePrice}）；缺省时 least-cost 无法计价。 */
  readonly pricing?: RoutePrice | undefined;
  /**
   * 该 entry 能接受的最大上下文 token（OBS-02，可选）：`by-context` 策略据此排除装不下的模型。
   * 缺省表示不限（不参与排除）。
   */
  readonly maxContextTokens?: number | undefined;
}
