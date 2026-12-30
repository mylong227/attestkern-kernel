
/**
 * @beta
 * git worktree 隔离结果。
 */
export interface Worktree {
  /** 隔离后的文件系统根（子智能体的 workspaceRoot）。 */
  readonly path: string;
  /**
   * 隔离方式：
   * - 'worktree'：基于 git worktree 的真实分支隔离；
   * - 'copy'：git 不可用或失败时的安全降级（整目录拷贝）。
   */
  readonly isolated: 'worktree' | 'copy';
  cleanupFailed?(): boolean;
  /** 释放隔离资源（worktree 模式移除 worktree；copy 模式删除目录）。 */
  cleanup(): Promise<void>;
}
