
/** 解析结果：可直接 spawn 的宿主命令 + 需要前置的参数。 */
export interface WindowsShimCommand {
  /** 实际可执行文件（node 或 .exe 绝对路径）。 */
  readonly command: string;
  /** 前置参数（通常是 npm 包的 JS 入口）。 */
  readonly argsPrefix: readonly string[];
}
