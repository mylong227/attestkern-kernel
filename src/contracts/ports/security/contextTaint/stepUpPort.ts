import type { StepUpReceipt } from "./stepUpReceipt.ts";
import type { StepUpRequest } from "./stepUpRequest.ts";

/** step-up 回执端口：必须绑定到具体请求；返回 undefined 表示未批准。 */
export interface StepUpPort {
  authorize(request: StepUpRequest): Promise<StepUpReceipt | undefined>;
}
