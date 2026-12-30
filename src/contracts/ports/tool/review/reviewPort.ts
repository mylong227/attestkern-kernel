import type { ReviewReport } from "./reviewReport.ts";
import type { ReviewRequest } from "./reviewRequest.ts";

/** 独立审查端口。 */
export interface ReviewPort {
  /** 有补丁时，只有全部写后内容与本次观测的磁盘文件一致才返回版本。 */
  observeRevision?(signal?: AbortSignal, postimages?: ReadonlyMap<string, string>): Promise<string | undefined>;
  review(request: ReviewRequest): Promise<ReviewReport>;
}
