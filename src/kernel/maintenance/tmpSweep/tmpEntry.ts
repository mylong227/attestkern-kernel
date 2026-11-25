
/** 一条候选条目。 */
export interface TmpEntry {
  /** 条目名。 */
  readonly name: string;
  /** 绝对路径。 */
  readonly path: string;
  /** 修改时间（毫秒）。 */
  readonly mtimeMs: number;
  /** 是否目录。 */
  readonly directory: boolean;
}
