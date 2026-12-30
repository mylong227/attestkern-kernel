
/** 隔离运行选项（禁布尔旗标参数：隔离/主仓/提交门禁各就各位）。 */
export interface WorkflowIsolatedRunOptions {
  /** 是否启用 worktree 隔离。 */
  readonly isolate: boolean;
  /** 主工作区根。 */
  readonly repoRoot: string;
  /** 提交前逐路径门禁（拒绝即抛错，主工作区保持不变）。 */
  readonly guard?: ((paths: readonly string[]) => Promise<void>) | undefined;
  /** 在应用补丁后的父树上验收。缺省时只允许与隔离结果严格一致的工作树。 */
  readonly verifyIntegration?: ((repoRoot: string, paths: readonly string[]) => Promise<boolean>) | undefined;
}
