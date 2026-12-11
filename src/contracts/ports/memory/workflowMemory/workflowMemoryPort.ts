import type { WorkflowMemoryEntry } from './workflowMemoryEntry.ts';

/** Workflow memory 端口。 */
export interface WorkflowMemoryPort {
  /**
   * 记录一条成功 workflow（同 task + steps 去重）。
   * @param task 任务描述
   * @param steps 工具步骤
   * @returns 无返回值
   */
  remember(task: string, steps: readonly string[]): Promise<void>;

  /**
   * 按任务词重叠召回相似 workflow。
   * @param task 当前任务
   * @param limit 最多条数
   * @returns 最近的相似条目
   */
  recall(task: string, limit?: number): Promise<readonly WorkflowMemoryEntry[]>;
}
