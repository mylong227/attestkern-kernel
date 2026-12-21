
/** 遍历期状态（递归用；`out` 为累积结果）。 */
export interface WalkState {
  /** 相对路径基准，允许仅扫描基准下的一棵子树。 */
  readonly absRoot: string;
  /** 结果累积（相对 POSIX 路径）。 */
  readonly out: string[];
  /** 还能纳入多少文件。 */
  remaining: number;
  /** 还能纳入多少字节。 */
  bytesLeft: number;
  /** 单文件字节上限。 */
  maxFileBytes: number;
  /** 是否因文件数 / 总字节上限而截断。 */
  truncated: boolean;
  /** 因单文件过大而被排除的文件数（如实回报，不静默）。 */
  skippedLarge: number;
  /** 已纳入文件的字节总数。 */
  bytesTaken: number;
}
