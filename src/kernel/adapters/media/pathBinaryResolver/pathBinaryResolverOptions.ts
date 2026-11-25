
/** 解析器依赖（全部显式注入，便于单测不碰真实文件系统）。 */
export interface PathBinaryResolverOptions {
  /** 待搜索目录（按顺序）。 */
  readonly directories: readonly string[];
  /** 可执行文件候选后缀（Windows 含 `.exe`/`.cmd`，POSIX 为空串）。 */
  readonly suffixes: readonly string[];
  /** 是否存在判定（生产注入 `existsSync`）。 */
  readonly exists: (candidate: string) => boolean;
}
