import type { WorkflowDef } from "../../../contracts/ports/autonomy/workflowDef.ts";

/** 运行日志首行（run.start）：自描述——**续跑只需 runId**，规格从本行读回。 */
export interface WorkflowRunHeader {
  /** 行类型判别符。 */
  readonly t: 'run.start';
  /** 运行 id（文件名安全）。 */
  readonly runId: string;
  /** 工作流名（可选，便于人读）。 */
  readonly name?: string | undefined;
  /** 规格规范化后的 sha256（续跑时校验同一份定义）。 */
  readonly specHash: string;
  /** 生效的同层并发上限。 */
  readonly maxConcurrency: number;
  /** 写入时刻（ISO）。 */
  readonly at: string;
  /** 完整规格（续跑时据此重建 DAG，避免「调用方记错定义」）。 */
  readonly spec: WorkflowDef;
}
