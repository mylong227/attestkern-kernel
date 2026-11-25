import type { PatchStep } from "./patchStep.ts";
import type { TraceFailure } from "./traceFailure.ts";

/** 补丁计划（schemaVersion 固定 1）。 */
export interface TracePatchPlan {
  readonly schemaVersion: 1;
  readonly failures: readonly TraceFailure[];
  readonly files: readonly string[];
  readonly commands: readonly string[];
  readonly steps: readonly PatchStep[];
}
