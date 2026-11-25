import type { WorkflowStepStatus } from "../../../contracts/ports/autonomy/workflowStepStatus.ts";

/** 一次裁决结果。 */
export interface ReadyVerdict {
  /** 可执行步骤 id（原顺序）。 */
  readonly runnable: readonly string[];
  /** 直接判终态的步骤。 */
  readonly settled: readonly {
    readonly id: string;
    readonly status: WorkflowStepStatus;
    readonly error: string;
  }[];
}
