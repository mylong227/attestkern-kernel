
/** 隔离运行选项（禁布尔旗标参数：隔离/主仓/提交门禁各就各位）。 */
export interface WorkflowIsolatedRunOptions {
  /** 是否启用 worktree 隔离。 */
  readonly isolate: boolean;
  /** 主工作区根。 */
  readonly repoRoot: string;
  /** 提交前逐路径门禁（拒绝即抛错，主工作区保持不变）。 */
  readonly guard?: ((paths: readonly string[]) => Promise<void>) | undefined;
}
