import type { TodoStatus } from '../todo/todoStatus.ts';

/** `todo_write` 触发的待办快照条目。 */
export interface TodoSnapshotEntry {
  readonly content: string;
  /** 待办状态（2026-11-07 审计 P2：此前退化 `string`，拼错状态不会被类型层拦住）。 */
  readonly status: TodoStatus;
  /** 稳定 id（可选，供依赖引用）。 */
  readonly id?: string;
  /** 依赖的前置步骤 id（可选）。 */
  readonly dependsOn?: readonly string[];
}
