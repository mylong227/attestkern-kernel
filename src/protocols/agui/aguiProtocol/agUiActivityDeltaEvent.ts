import type { AgUiBaseEvent } from "./agUiBaseEvent.ts";
import type { AgUiJsonPatchOperation } from "./agUiJsonPatchOperation.ts";

/** ACTIVITY_DELTA：对既有活动应用 JSON Patch 增量。 */
export interface AgUiActivityDeltaEvent extends AgUiBaseEvent {
  /** 判别字段。 */
  readonly type: 'ACTIVITY_DELTA';
  /** 目标活动消息 id（与对应快照一致）。 */
  readonly messageId: string;
  /** 活动类型（与最近一次快照一致）。 */
  readonly activityType: string;
  /** RFC 6902 补丁（应用到活动 content 上）。 */
  readonly patch: readonly AgUiJsonPatchOperation[];
}
