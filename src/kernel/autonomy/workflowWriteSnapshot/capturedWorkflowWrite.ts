import type { FileSnapshot } from './fileSnapshot.ts';
import type { WorkflowSkippedWrite } from './workflowSkippedWrite.ts';

/** 声明写集捕获结果：文件快照与跳过留痕（由快照句柄包装）。 */
export interface CapturedWorkflowWrite {
  readonly entries: readonly FileSnapshot[];
  readonly skipped: readonly WorkflowSkippedWrite[];
}
