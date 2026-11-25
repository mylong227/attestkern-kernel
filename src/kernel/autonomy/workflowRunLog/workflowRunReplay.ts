import type { WorkflowStepStatus } from "../../../contracts/ports/autonomy/workflowStepStatus.ts";
import type { WorkflowRunHeader } from "./workflowRunHeader.ts";

/** 续跑所需的**回放状态**（只读投影，不让调用方拿到半解析的内部结构）。 */
export interface WorkflowRunReplay {
  /** 运行首行（含规格与并发上限）。 */
  readonly header: WorkflowRunHeader;
  /** 已有终态的步骤（done / failed / skipped / blocked / cancelled）。 */
  readonly statuses: ReadonlyMap<string, WorkflowStepStatus>;
  /** `done` 步骤的产出（可直接注入下游 prompt）。 */
  readonly outputs: ReadonlyMap<string, string>;
  /** 起过但没有终态的步骤 = 崩溃点（续跑必须重跑它们）。 */
  readonly interrupted: ReadonlySet<string>;
  /** 各步骤已发生的尝试次数（id → 次数）。 */
  readonly attempts: ReadonlyMap<string, number>;
  /** 上一次运行是否已写下 `run.end`。 */
  readonly ended: boolean;
}
