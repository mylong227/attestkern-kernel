import type { CompressReport } from "./compressReport.ts";
import type { ContextSegment } from "./contextSegment.ts";

/** 压缩结果。 */
export interface CompressResult {
  readonly segments: readonly ContextSegment[];
  readonly report: CompressReport;
}
