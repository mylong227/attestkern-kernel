import type { ModelRouterEntryConfig } from '../../../contracts/ports/config/modelRouterEntryConfig.ts';
import { ConfigError } from '../../../contracts/errors/configError.ts';
import type { RoutePrice } from '../../../contracts/ports/model/model.ts';
import { Shape } from '../../../foundation/shape/shape.ts';

/** 单档价目形状：两个必填有限数 + 两个可选缓存价（语义复核另查非负）。 */
const ROUTE_PRICE_SHAPE = Shape.objectOf({
  inputPer1M: Shape.isNumber,
  outputPer1M: Shape.isNumber,
  cachedInputPer1M: Shape.optional(Shape.isNumber),
  cacheWriteInputPer1M: Shape.optional(Shape.isNumber),
});

/** 路由选择和预算计费共用同一份单位转换与校验。 */
export class RouterEntryPricing {
  public static isPrice(value: unknown): value is RoutePrice {
    return ROUTE_PRICE_SHAPE(value);
  }

  public static hasNegativePrice(price: RoutePrice): boolean {
    return [price.inputPer1M, price.outputPer1M, price.cachedInputPer1M, price.cacheWriteInputPer1M].some(
      (value) => value !== undefined && value < 0,
    );
  }

  public static normalize(pricing: NonNullable<ModelRouterEntryConfig['pricing']>): RoutePrice {
    const normalized: RoutePrice =
      'inputPer1M' in pricing
        ? pricing
        : {
            inputPer1M: pricing.inputPer1k * 1_000,
            outputPer1M: pricing.outputPer1k * 1_000,
          };
    if (!RouterEntryPricing.isPrice(normalized) || RouterEntryPricing.hasNegativePrice(normalized)) {
      throw new ConfigError(
        `modelRouter 定价非法（input/output/cached 必须是有限非负数）：${String(JSON.stringify(normalized))}`,
      );
    }
    return normalized;
  }
}
