import type { LongHorizonFeature } from "./longHorizonFeature.ts";

/** `markFeature()` 结果。 */
export interface LongHorizonFeatureResult {
  /** 是否更新成功。 */
  readonly ok: boolean;
  /** 更新后的功能项（失败时 undefined）。 */
  readonly feature: LongHorizonFeature | undefined;
  /** 失败原因。 */
  readonly reason: string | undefined;
}
