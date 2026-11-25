import type { AgUiBaseEvent } from "./agUiBaseEvent.ts";

/** RUN_ERROR：一次 run 失败或被取消。 */
export interface AgUiRunErrorEvent extends AgUiBaseEvent {
  /** 判别字段。 */
  readonly type: 'RUN_ERROR';
  /** 可读错误信息。 */
  readonly message: string;
  /** 错误码（取消为 `CANCELLED`）。 */
  readonly code?: string;
}
