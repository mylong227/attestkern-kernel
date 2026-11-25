
/** 单次扫描的中间状态（可变容器，仅在 {@link ShellCommandParser.parse} 内短生命周期使用）。 */
export interface ScanState {
  /** 已闭合的命令段。 */
  segments: string[];
  /** 当前段缓冲。 */
  buffer: string;
  /** 是否出现命令替换。 */
  hasSubstitution: boolean;
  /** 是否出现重定向。 */
  hasRedirection: boolean;
  /** 是否出现命令串联。 */
  hasChaining: boolean;
  /** 首个致死原因（fail-closed）。 */
  failure: string | undefined;
}
