import type { PendingHandlers } from "../../../../contracts/ports/util/pendingHandlers.ts";

/** 表内条目：处理器 + 超时句柄（无超时时缺省）。 */
export interface PendingEntry<T> {
  readonly handlers: PendingHandlers<T>;
  readonly timer?: ReturnType<typeof setTimeout>;
}
