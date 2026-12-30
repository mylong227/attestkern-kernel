import type { FileSnapshot } from './fileSnapshot.ts';
import type { CheckpointPreview } from '../../runtime/checkpointManager/checkpointPreview.ts';

/** 工作区快照端口。 */
export interface WorkspaceSnapshotPort {
  readonly name: string;
  /** 捕获当前工作树相对 HEAD 的差异（仅会话触碰的文件）。 */
  capture(root: string, mode?: 'checkpoint'): Promise<FileSnapshot>;
  restoreTargets?(root: string, snapshot: FileSnapshot): Promise<FileSnapshot>;
  /** 只读检查快照内路径，不触发 git、恢复、审批或命令执行。 */
  preview?(root: string, snapshot: FileSnapshot): Promise<CheckpointPreview['entries']>;
  /** 将快照写回工作树（覆盖已存在文件；`content=null` 的条目删除对应文件）。 */
  restore(
    root: string, snapshot: FileSnapshot, expected?: FileSnapshot & { readonly identity: string },
  ): Promise<void>;
}
