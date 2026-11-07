/**
 * 配置文件中 `interjection` 段的形状（原始 JSON 值，未校验）。
 *
 * 七个字段均可缺省（缺省即逐键回落 `defaults/interjection.json` 的出厂词表，
 * 见 `core/steering/interjectionLexicon` 的 `resolve`）；写了哪键整体替换哪键。
 * 词表为**子串匹配**（小写化后 `includes`），`ackPattern` 为整句全匹配正则源串。
 */
export interface InterjectionConfig {
  /** 「停止当前 / 换个任务」词表（命中即判无关，优先级最高）。 */
  readonly interruptMarkers?: readonly string[] | undefined;
  /** 「同一任务」关联词表（命中即判相关）。 */
  readonly relatedMarkers?: readonly string[] | undefined;
  /** 短确认句正则源串（整句全匹配；编译固定加 `i` 旗标）。 */
  readonly ackPattern?: string | undefined;
  /** 词面重合的停用词表（中文双字切分与英文词均剔除）。 */
  readonly stopTokens?: readonly string[] | undefined;
  /** 上下文最多取几条消息（1–200）。 */
  readonly contextMessages?: number | undefined;
  /** 单条消息截断长度（1–1000000）。 */
  readonly contextChars?: number | undefined;
  /** 词面重合比例阈值（0–1；新文本非停用词重合比例 ≥ 该值才判相关）。 */
  readonly overlapRatio?: number | undefined;
}
