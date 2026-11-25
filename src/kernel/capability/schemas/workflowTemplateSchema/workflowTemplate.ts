import type { WorkflowStep } from "./workflowStep.ts";

/** 工作流模板本体。 */
export interface WorkflowTemplate {
  /** 模板名（资产名）。 */
  readonly name: string;
  /** 模板用途描述。 */
  readonly description: string;
  /** 模板外部输入（不在 `produces` 里但被 `requires` 引用的名字必须在此声明）。 */
  readonly inputs: readonly string[];
  /** 有序步骤。 */
  readonly steps: readonly WorkflowStep[];
}
