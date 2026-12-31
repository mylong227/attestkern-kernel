import type { FileSnapshotEntry } from './fileSnapshotEntry.ts';

/** 工作区文件快照（可序列化）。 */
export interface FileSnapshot {
  /** 工作区根（用于校验，避免还原到错误目录）。 */
  readonly root: string;
  /** 回合内打点时已完成的写入，用于从整回合差异中扣除检查点之前的前缀。 */
  readonly turnBoundary?: {
    readonly turnId: string;
    readonly changes: readonly { path: string; before: string | null; after: string | null }[];
  };
  /** 捕获时可核实的工作区根与暂存区身份。 */
  readonly workspaceIdentity?: string;
  /** 会话触碰文件条目。 */
  readonly entries: readonly FileSnapshotEntry[];
}
