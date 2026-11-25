import type { AgUiBaseEvent } from "./agUiBaseEvent.ts";

/** STATE_SNAPSHOT：完整状态快照（todos / plan）。 */
export interface AgUiStateSnapshotEvent extends AgUiBaseEvent {
  /** 判别字段。 */
  readonly type: 'STATE_SNAPSHOT';
  /** 状态快照（前端应以整份替换本地状态）。 */
  readonly snapshot: unknown;
}
