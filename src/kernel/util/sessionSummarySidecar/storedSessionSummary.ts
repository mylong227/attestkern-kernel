import type { SessionSummary } from "../sessionSummaryBuilder.ts";

/** 读取结果（调用方用 size 与当前文件大小比对）。 */
export interface StoredSessionSummary {
  /** 写入旁路时 `.jsonl` 的字节数。 */
  readonly size: number;
  /** 摘要。 */
  readonly summary: SessionSummary;
}
