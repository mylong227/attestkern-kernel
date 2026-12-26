import type { SessionSummary } from "../sessionSummaryBuilder.ts";

/** 旁路文件内容。 */
export interface SummaryPayload {
  readonly version: number;
  /** 对应 `.jsonl` 的字节数。 */
  readonly size: number;
  /** 摘要。 */
  readonly summary: SessionSummary;
}
