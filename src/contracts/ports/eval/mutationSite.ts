/** 一个不变量的变异锚点：源文件、.fail-closed 判定标记与守卫测试。 */
export interface MutationSite {
  /** 不变量短码（四个：APPEND_ONLY / TOOL_CALL_PAIR / COMPACTION_DETERMINISM / RECEIPT_CHAIN_LINEAR）。 */
  readonly invariant: string;
  /** 不变量判定所在的源文件（仓库相对路径）。 */
  readonly source: string;
  /** 变异算子要命中的判定标记（至少一处；该标记被删即视为守卫失效）。 */
  readonly enforcementToken: string;
  /** 真实变异要替换的唯一源码片段。 */
  readonly mutationTarget: string;
  /** 替换后的语义破坏片段；测试必须杀死它。 */
  readonly mutationReplacement: string;
  /** 守卫测试文件（仓库相对路径）。 */
  readonly guardTest: string;
  /** 守卫测试至少应有的 `test(`/`it(` 用例数（低于即视为守卫被削弱）。 */
  readonly minCases: number;
}
