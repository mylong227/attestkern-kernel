import type { AgUiBaseEvent } from "./agUiBaseEvent.ts";

/** STEP_FINISHED：run 内一个步骤结束（可选事件，本适配层暂不主动产生）。 */
export interface AgUiStepFinishedEvent extends AgUiBaseEvent {
  /** 判别字段。 */
  readonly type: 'STEP_FINISHED';
  /** 步骤名（与对应 STEP_STARTED 相同）。 */
  readonly stepName: string;
}
