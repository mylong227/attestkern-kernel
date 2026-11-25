import type { WorkflowRunEndLine } from "./workflowRunEndLine.ts";
import type { WorkflowRunHeader } from "./workflowRunHeader.ts";
import type { WorkflowStepEndLine } from "./workflowStepEndLine.ts";
import type { WorkflowStepStartLine } from "./workflowStepStartLine.ts";

/** 运行日志的一行（联合类型）。 */
export type WorkflowRunLine =
  WorkflowRunHeader | WorkflowStepStartLine | WorkflowStepEndLine | WorkflowRunEndLine;
