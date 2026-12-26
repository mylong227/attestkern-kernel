import type { CompressStageMetric } from "./compressStageMetric.ts";

/** 压缩报告。 */
export interface CompressReport {
  readonly originalBytes: number;
  readonly compressedBytes: number;
  /** 压缩后 / 压缩前 ∈ (0,1]，越小越省。 */
  readonly ratio: number;
  readonly savedBytes: number;
  readonly stages: readonly CompressStageMetric[];
}
