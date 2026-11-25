import type { AgUiBaseEvent } from "./agUiBaseEvent.ts";

/** STEP_STARTED：run 内一个步骤开始（可选事件，本适配层暂不主动产生）。 */
export interface AgUiStepStartedEvent extends AgUiBaseEvent {
  /** 判别字段。 */
  readonly type: 'STEP_STARTED';
  /** 步骤名（与对应 STEP_FINISHED 配对）。 */
  readonly stepName: string;
}
