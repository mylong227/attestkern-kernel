import type { CaptureBudget } from "./captureBudget.ts";

/** 一次捕获的上下文（根、预算）。 */
export interface CaptureContext {
  readonly root: string;
  readonly budget: CaptureBudget;
}
