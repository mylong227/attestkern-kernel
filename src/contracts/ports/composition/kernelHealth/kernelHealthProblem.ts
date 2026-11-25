
/** 单条问题（机读码 + 人读细节）。 */
export interface KernelHealthProblem {
  /** 机读问题码（如 `TELEMETRY_CHAIN_BROKEN` / `SENTINEL_SECTION_FAILED`）。 */
  readonly code: string;
  /** 人读细节（已脱敏，不含密钥/正文）。 */
  readonly detail: string;
}
