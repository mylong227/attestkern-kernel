import type { WorkflowSkippedWrite } from "./workflowSkippedWrite.ts";

/**
 * 回滚报告（R4/p09-4）。
 *
 * `restored` **只计真正写回/删除的文件**（旧实现把「处理过的条目数」当 restored：原本不存在
 * 且确实没被创建、或读不到内容的条目也 +1，日志读起来像回滚成功，可审计性失真）。
 * `skipped` 如实列出全部跳过项（捕获期 + 回滚期）。
 */
export interface WorkflowRestoreReport {
  /** 真正恢复/删除的文件数。 */
  readonly restored: number;
  /** 跳过项（含原因）。 */
  readonly skipped: readonly WorkflowSkippedWrite[];
}
