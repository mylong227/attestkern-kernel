import type { SourceCapability } from '../../security/capflow/sourceCapability.ts';

/** 一条检索供给片段（注入上下文前已完成来源标记与注入扫描）。 */
export interface RetrievalSnippet {
  /** 来源文档 id（`RetrievalDoc.id` = 源事件 id，审计可回溯）。 */
  readonly sourceDocId: string;
  /** 后端排序得分（原样透传，不重排）。 */
  readonly score: number;
  /** 片段文本（后端已裁剪）。 */
  readonly text: string;
  /**
   * 来源能力（沿用 M59 `SourceCapability` 语义）。
   * 检索片段在**本轮工具执行前**就进入注意力 ⇒ M68 起一律 `injected-untrusted`
   * （独立授能力——CapFlow 策略可对「注入面 × mutating sink」结构化裁决）。
   */
  readonly sourceCapability: SourceCapability;
}
