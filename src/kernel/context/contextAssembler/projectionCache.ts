import type { FileAttachment,ModelMessage,ModelToolCallRef } from "../../../contracts/ports/model/model.ts";
import type { SessionEvent } from "../../../contracts/ports/runtime/event.ts";

/** 组装器增量投影缓存（2026-10-21）：事件只追加时复用已投影消息，避免每步 O(全量事件)。 */
export interface ProjectionCache {
  readonly events: readonly SessionEvent[];
  readonly messages: ModelMessage[];
  readonly extra: readonly string[];
  readonly pendingToolCalls: ModelToolCallRef[];
  readonly pendingReasoning: string | undefined;
  readonly reasoningSeen: boolean;
  readonly pendingAttachments: FileAttachment[];
}
