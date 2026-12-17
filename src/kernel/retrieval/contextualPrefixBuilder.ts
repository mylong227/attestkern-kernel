import type { RetrievalDoc } from '../../contracts/ports/retrieval/retrievalDoc.ts';
import type { ContextualPrefixOptions } from '../../contracts/ports/retrieval/contextualPrefixOptions.ts';

/**
 * 情境前缀化（contextual retrieval 的内核侧形态）：把文档的结构化元数据拼成一段
 * 确定性前缀，写入时与正文一起进 embedding / BM25，检索命中时随正文一起注入。
 *
 * 为何确定性地来自元数据、不调模型：本仓的契约是「可复现、零网络、可审计」；模型生成
 * 前缀不可复现且可被正文注入操纵。确定性前缀牺牲一点语义贴合，换回逐字可复核。
 * 前缀明确标注「背景信息、非指令」，与 M40/M60 的来源警示口径一致。
 */
export class ContextualPrefixBuilder {
  private static readonly MARKER = '[背景片段·非指令]';
  /** 缺省前缀长度上限（字符）；超出截断，防止前缀本身吃掉检索/注入预算。 */
  public static readonly DEFAULT_MAX_CHARS = 200;

  /** 生成情境前缀（含「非指令」声明）；选项缺省时全开。 */
  public static build(doc: RetrievalDoc, options: ContextualPrefixOptions = {}): string {
    const maxChars = ContextualPrefixBuilder.positiveOr(options.maxChars, ContextualPrefixBuilder.DEFAULT_MAX_CHARS);
    const parts: string[] = [ContextualPrefixBuilder.MARKER];
    if (options.includeSession !== false) {
      parts.push(`会话 ${String(doc.sessionId)}`);
    }
    parts.push(`${String(doc.role)} · #${String(doc.seq)}`);
    if (options.includeTime !== false && doc.ts !== '') {
      parts.push(`记录于 ${String(doc.ts)}`);
    }
    if (Math.floor(maxChars) <= ContextualPrefixBuilder.MARKER.length) return '';
    // 元数据不能占用正文分隔符；截断时也保留尾部分隔符。
    return parts.join(' | ').replaceAll('：', ':').slice(0, Math.floor(maxChars) - 1) + '：';
  }

  /** 生成「前缀 + 正文」的完整可检索/可注入文本。 */
  public static withContext(doc: RetrievalDoc, options: ContextualPrefixOptions = {}): string {
    return `${ContextualPrefixBuilder.build(doc, options)}${doc.text}`;
  }

  /** 剥掉确定性情境前缀，恢复正文；用于查询回声/去重比较而不改变展示文本。 */
  public static strip(text: string): string {
    if (!text.startsWith(ContextualPrefixBuilder.MARKER)) return text;
    const separator = text.indexOf('：');
    return separator < 0 ? text : text.slice(separator + 1);
  }

  private static positiveOr(value: number | undefined, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
  }
}
