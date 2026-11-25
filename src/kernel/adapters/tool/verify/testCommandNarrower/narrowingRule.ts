
/** 一条运行器收窄规则。 */
export interface NarrowingRule {
  /** 命令是否属于该运行器（匹配命令开头）。 */
  readonly pattern: RegExp;
  /**
   * 从测试文件路径推出该运行器要的目标（返回 `undefined` 表示这个文件不适用本规则）。
   */
  readonly targetOf: (file: string) => string | undefined;
  /** 去掉命令尾部已有的「范围参数」再追加目标（如 `go test ./...` 的 `./...`）。 */
  readonly strip?: RegExp;
  /** 把目标拼进命令。 */
  readonly build: (command: string, targets: readonly string[]) => string;
}
