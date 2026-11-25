
import type { MediaProcessRequest } from "./mediaProcessRunner/mediaProcessRequest.ts";
export type { MediaProcessOutcome } from "./mediaProcessRunner/mediaProcessOutcome.ts";
export type { MediaProcessRequest } from "./mediaProcessRunner/mediaProcessRequest.ts";

import type { MediaProcessOutcome } from "./mediaProcessRunner/mediaProcessOutcome.ts";

/** 媒体子进程执行端口。 */
export interface MediaProcessRunner {
  /**
   * 在受控预算内执行一条命令。
   *
   * @param request 执行请求。
   * @returns 单次执行结果（不抛异常）。
   */
  run(request: MediaProcessRequest): Promise<MediaProcessOutcome>;
}
