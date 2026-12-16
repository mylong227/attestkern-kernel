/**
 * 情境前缀化选项（contextual retrieval）。
 *
 * 写入时给正文加一段确定性情境前缀（来源角色 + 会话 + 时间窗），供 embedding 与 BM25
 * 共用同一份文本；本内核不调模型生成前缀——前缀来自结构化元数据，确定性可复核。
 */
export interface ContextualPrefixOptions {
  /** 前缀最大字符数（截断上限，缺省 200；0 表示不截断）。 */
  readonly maxChars?: number | undefined;
  /** 是否包含会话 id；缺省 true。 */
  readonly includeSession?: boolean | undefined;
  /** 是否包含时间（ISO）；缺省 true。 */
  readonly includeTime?: boolean | undefined;
}
