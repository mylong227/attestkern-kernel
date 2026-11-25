import type { AgUiBaseEvent } from "./agUiBaseEvent.ts";

/** RUN_STARTED：一次 agent run 开始。 */
export interface AgUiRunStartedEvent extends AgUiBaseEvent {
  /** 判别字段。 */
  readonly type: 'RUN_STARTED';
  /** 会话线程 id。 */
  readonly threadId: string;
  /** 本次 run id。 */
  readonly runId: string;
  /** 本次输入（可选）。 */
  readonly input?: unknown;
}
