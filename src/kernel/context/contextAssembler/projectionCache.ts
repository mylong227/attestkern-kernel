import type { FileAttachment, ModelMessage, ModelToolCallRef } from "../../../contracts/ports/model/model.ts";
import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';

/** 组装器增量投影缓存（2026-10-21）：事件只追加时复用已投影消息，避免每步 O(全量事件)。 */
export interface ProjectionCache {
  /**
   * 上一次投影用的事件数组**只读引用**（2026-12-11 去拷贝：recorder 的 snapshot 本身不可变，
   * 每步再整份浅拷贝是 O(N) 冗余）。这里只用于前缀对象身份比对，绝不写入。
   */
  readonly events: readonly SessionEvent[];
  /**
   * 上一次投影覆盖的事件条数（与 {@link ProjectionCache.events} 分开存）。
   *
   * 为什么必须单独记：事件数组按引用保存后，若调用方在同一数组上追加（recorder 之外的
   * 合法用法），`events.length` 会一起变大——用 `events.length` 当起点会漏投影新事件。
   */
  readonly eventCount: number;
  /**
   * 上一次返回给调用方的消息数组**同一引用**（不再复制一份）：复用路径只做一次浅拷贝，
   * 缓存本身与返回值共享同一个数组。调用方必须按只读使用（本文件与下游均不原地改写）。
   */
  readonly messages: ModelMessage[];
  readonly extra: readonly string[];
  readonly pendingToolCalls: ModelToolCallRef[];
  readonly pendingReasoning: string | undefined;
  readonly reasoningSeen: boolean;
  readonly pendingAttachments: FileAttachment[];
}
