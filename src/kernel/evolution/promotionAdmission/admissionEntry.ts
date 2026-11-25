import type { PromotionVerdict } from "../../../contracts/ports/runtime/evolution.ts";

/** 准入扫描条目（候选 + 裁决 + 在降序序列中的下标）。 */
export interface AdmissionEntry {
  readonly verdict: PromotionVerdict;
  readonly index: number;
}
