import type { WorkflowSkippedReason } from "./workflowSkippedReason.ts";

/**
 * 捕获期/回滚期被跳过的声明写集条目（R4/p09-4）。
 *
 * 类文档承诺「目录/通配符跳过并留痕」，旧实现只 `continue`——步骤声明 `writes: ['src']`
 * 时快照为空、日志 `files: 0, restored: 0`，作者据 `rollbackOnFailure: true` 以为已回滚，
 * 实际整步副作用留在工作区且没有任何一条记录说明「你声明的写集没被快照」。
 */
export interface WorkflowSkippedWrite {
  /** 声明原文（`WorkflowStep.writes` 里的那一项）。 */
  readonly path: string;
  /** 跳过原因（机读码）。 */
  readonly reason: WorkflowSkippedReason;
}
