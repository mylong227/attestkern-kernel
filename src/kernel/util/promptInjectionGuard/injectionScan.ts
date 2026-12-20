import { type ContentTrustTier } from "../toolOutputTrust.ts";
import type { InjectionHit } from "./injectionHit.ts";

export interface InjectionScan {
  /** 是否判定为注入（强规则命中，或弱证据数达到该来源阈值）。 */
  readonly blocked: boolean;
  /** 命中规则数（强 + 弱；扫描器异常时为 -1）。 */
  readonly score: number;
  /** 命中的规则明细。 */
  readonly hits: readonly InjectionHit[];
  /** 本次判定所用的来源信任级。 */
  readonly tier: ContentTrustTier;
}
