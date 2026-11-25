import type { LockMode } from "./lockMode.ts";
import type { LockRelease } from "./lockRelease.ts";

/** 等待者。 */
export interface Waiter {
  readonly mode: LockMode;
  readonly resolve: (release: LockRelease) => void;
  readonly reject: (error: Error) => void;
  timer?: ReturnType<typeof setTimeout> | undefined;
  signal?: AbortSignal | undefined;
  onAbort?: (() => void) | undefined;
  settled: boolean;
}
