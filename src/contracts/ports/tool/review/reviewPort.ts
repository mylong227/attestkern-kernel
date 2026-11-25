import type { ReviewReport } from "./reviewReport.ts";
import type { ReviewRequest } from "./reviewRequest.ts";

/** 独立审查端口。 */
export interface ReviewPort {
  review(request: ReviewRequest): Promise<ReviewReport>;
}
