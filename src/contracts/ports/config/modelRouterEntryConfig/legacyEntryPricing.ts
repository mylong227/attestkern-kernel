
/**
 * 旧版「每千 token」定价（**仅为兼容读取**；写入侧一律用 {@link RoutePrice}）。
 */
export interface LegacyEntryPricing {
  readonly inputPer1k: number;
  readonly outputPer1k: number;
}
