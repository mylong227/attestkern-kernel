import type { AgUiBaseEvent } from "./agUiBaseEvent.ts";
import type { AgUiJsonPatchOperation } from "./agUiJsonPatchOperation.ts";

/** STATE_DELTA：JSON Patch 增量（首个状态用快照，后续变化用补丁）。 */
export interface AgUiStateDeltaEvent extends AgUiBaseEvent {
  /** 判别字段。 */
  readonly type: 'STATE_DELTA';
  /** RFC 6902 补丁（非空；无状态变化时不发事件）。 */
  readonly delta: readonly AgUiJsonPatchOperation[];
}
