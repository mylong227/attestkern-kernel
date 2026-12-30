
/** 一条「测试症状 → 测试命令」规则。 */
export interface TestSymptomRule {
  /** 命中后采用的测试命令。 */
  readonly command: string;
  readonly extensions: readonly string[];
  /** 证据判定：给定仓库根目录，返回该症状是否成立。 */
  readonly matches: (root: string) => boolean;
}
