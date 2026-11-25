import type { AgUiBaseEvent } from "./agUiBaseEvent.ts";

/** RAW：外部事件透传。 */
export interface AgUiRawEvent extends AgUiBaseEvent {
  /** 判别字段。 */
  readonly type: 'RAW';
  /** 原始事件。 */
  readonly event: unknown;
  /** 来源。 */
  readonly source?: string;
}
