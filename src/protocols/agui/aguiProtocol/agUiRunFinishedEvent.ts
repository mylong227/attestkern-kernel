import type { AgUiBaseEvent } from "./agUiBaseEvent.ts";

/** RUN_FINISHED：一次 run 正常结束。 */
export interface AgUiRunFinishedEvent extends AgUiBaseEvent {
  /** 判别字段。 */
  readonly type: 'RUN_FINISHED';
  /** 会话线程 id。 */
  readonly threadId: string;
  /** 本次 run id。 */
  readonly runId: string;
  /** 结果（finalText / steps 等）。 */
  readonly result?: unknown;
}
