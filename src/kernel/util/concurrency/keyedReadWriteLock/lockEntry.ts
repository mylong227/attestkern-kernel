import type { Waiter } from "./waiter.ts";

/** 单 key 状态。 */
export interface LockEntry {
  readers: number;
  writer: boolean;
  readonly queue: Waiter[];
}
