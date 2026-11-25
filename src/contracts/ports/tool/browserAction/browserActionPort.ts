import type { BrowserActionRequest } from "./browserActionRequest.ts";
import type { BrowserActionResult } from "./browserActionResult.ts";

/** 浏览器动作端口。 */
export interface BrowserActionPort {
  /** 执行一个动作。 */
  act(request: BrowserActionRequest): Promise<BrowserActionResult>;
}
