import type { Collector } from "./collector.ts";

/** 一次执行的内部状态（`run` 与其终止装配共享，避免把 `run` 撑成超长函数）。 */
export interface RunState {
  readonly out: Collector;
  readonly err: Collector;
  timedOut: boolean;
  overflowed: boolean;
  aborted: boolean;
  settled: boolean;
}
