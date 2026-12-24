import type { CacheMissCause } from "../../../contracts/ports/telemetry/cacheHitRate/cacheMissCause.ts";

/** 一次分因结果（结论 + 一句话理由 + 原始证据）。 */
export interface CacheMissAttribution {
  /** 分因。 */
  readonly cause: CacheMissCause;
  /** 可直接进日志/面板的**一句话理由**（含具体数字，便于当场核对）。 */
  readonly reason: string;
  /** 原始证据（判据与排障都读它，不含推断）。 */
  readonly evidence: Readonly<Record<string, unknown>>;
}
