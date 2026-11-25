
/** 单个目录项的判定结果（两条驱动共用同一份闸门，只差是否让出）。 */
export type CorpusWalkDecision =
  /** 不纳入、也不下钻（忽略清单 / 符号链接 / 非源码类型 / 单文件过大）。 */
  | 'skip'
  /** 目录且未被忽略：交给驱动递归下钻。 */
  | 'descend'
  /** 已纳入并记账（不可变结果已就地写入 `state.out`）。 */
  | 'include'
  /** 命中文件数 / 总字节上限：`state.truncated` 已置位，驱动须立即停止整棵遍历。 */
  | 'truncate';
