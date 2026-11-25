import type { RoutePrice } from "../../../../contracts/ports/model/model.ts";
import type { PriceSource } from "./priceSource.ts";

/** 一次定价解析的结果（价格 + 命中的键 + 来源）。 */
export interface PriceResolution {
  /** 生效单价。 */
  readonly price: RoutePrice;
  /** 命中的价目表键；未命中（`fallback`）时为 null。 */
  readonly key: string | null;
  /** 命中来源。 */
  readonly source: PriceSource;
}
