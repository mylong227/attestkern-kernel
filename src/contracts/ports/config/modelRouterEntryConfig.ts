import type { RoutePrice } from '../model/routePrice.ts';
import type { LegacyEntryPricing } from "./modelRouterEntryConfig/legacyEntryPricing.ts";

/**
 * 模型路由条目配置（底层适配器 + 模型名 + 可选定价）。
 *
 * 已从 `config/configFile.ts` 外迁到 ports/config：原文件退化为纯再导出桶，调用点零改动。
 * 2026-11-07 审计 P2：定价从「每千 token」的两字段内联形状收敛到统一的 {@link RoutePrice}
 *（每百万 token）——此前同一概念在配置面按千、在预算面按百万，换算散落在两处。
 */
export interface ModelRouterEntryConfig {
  readonly model: string;
  /** 底层适配器类型（缺省 mock）；构造时复用既有的模型适配器逻辑。 */
  readonly adapter?: import('../model/modelAdapterId.ts').ModelAdapterId;
  /**
   * 每百万 token 定价（USD），least-cost 用。
   *
   * 兼容：旧配置的 `{ inputPer1k, outputPer1k }` 仍被接受（读取时 ×1000 归一），
   * 见 {@link LegacyEntryPricing}；新配置应直接写 `inputPer1M` / `outputPer1M`。
   */
  readonly pricing?: RoutePrice | LegacyEntryPricing;
  /** 该 entry 能接受的最大上下文 token（by-context 用；缺省不限）。 */
  readonly maxContextTokens?: number;
}
export type { LegacyEntryPricing } from "./modelRouterEntryConfig/legacyEntryPricing.ts";
