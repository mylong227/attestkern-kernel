
/** 遍历选项。 */
export interface WorkspaceWalkOptions {
  /** 最多返回多少文件（默认 {@link WorkspaceFileWalker.DEFAULT_MAX_FILES}）。 */
  readonly maxFiles?: number;
  /** 最大目录深度（根目录下第一层为 1，默认 32）。 */
  readonly maxDepth?: number;
  /** 额外忽略的目录名（叠加在内置清单之上）。 */
  readonly ignoredDirs?: readonly string[];
  /**
   * 是否启用内置通用忽略清单（默认 true）。
   *
   * 显式 `false` 时**只**使用 `ignoredDirs`——宿主的工作区结构与默认规则不同（例如把
   * 源码放在 `dist/`）时可完全接管，而不是被迫接受内置清单。
   */
  readonly defaultIgnores?: boolean;
  /** 是否包含点文件 / 点目录（默认 false）。 */
  readonly includeHidden?: boolean;
}
