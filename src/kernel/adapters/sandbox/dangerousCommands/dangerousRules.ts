import type { FlagSetRule } from "./flagSetRule.ts";

/** 单一真源的加载结果：短语表 + 结构层旗标集。 */
export interface DangerousRules {
  /** 规范化后的子串短语。 */
  readonly patterns: readonly string[];
  /** 结构层旗标集规则。 */
  readonly flagSets: readonly FlagSetRule[];
}
