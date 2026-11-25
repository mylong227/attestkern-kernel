
/** 遍历选项。 */
export interface WorkspaceWalkOptions {
  /** 最多返回多少文件（默认 {@link WorkspaceFileWalker.DEFAULT_MAX_FILES}）。 */
  readonly maxFiles?: number;
  /** 最大目录深度（根目录下第一层为 1，默认 32）。 */
  readonly maxDepth?: number;
  /** 额外忽略的目录名（叠加在内置清单之上）。 */
  readonly ignoredDirs?: readonly string[];
  /** 是否包含点文件 / 点目录（默认 false）。 */
  readonly includeHidden?: boolean;
}
