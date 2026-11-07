import type { SessionEvent } from '../../../contracts/ports/runtime/event.ts';
import { defaultInterjectionLexicon } from './interjectionLexicon.ts';
import type { InterjectionLexicon } from './interjectionLexicon.ts';

/** 判定依据（透传给 UI / 日志，便于解释"为什么被打断"）。 */
export type InterjectionReason =
  | 'attachment-only'
  | 'interrupt-marker'
  | 'related-marker'
  | 'acknowledgement'
  | 'lexical-overlap'
  | 'new-topic';

/** 一次插话判定结果。 */
export interface InterjectionDecision {
  /** 是否与当前任务相关（true=并入当前任务；false=中断并开启新任务）。 */
  readonly related: boolean;
  /** 判定依据。 */
  readonly reason: InterjectionReason;
  /** 词面重合度（0–1；无重合为 0，仅用于观测与解释）。 */
  readonly score: number;
}

/**
 * 插话相关性判定器（纯函数，零状态）。
 *
 * 词表与判定旋钮**全部来自配置**：出厂值在 `defaults/interjection.json`
 * （见 {@link defaultInterjectionLexicon}），用户侧经 `omniharness.json` 的 `interjection`
 * 段逐键覆盖（`config/interjectionConfigValidator` 加载期校验）。缺省走出厂词表，
 * 需要定制时注入 {@link InterjectionLexicon}——本类不再持有任何词面常量。
 */
export class InterjectionClassifier {
  /**
   * 从会话事件里取最近若干条对话文本（user / assistant 的 content）。
   *
   * 只取 `content` 字符串：图片/文件附件本身不参与文本相似度（它们已由调用方直接
   * 作为附件并入），工具调用与系统提示也不该算"用户话题"。
   * @param events 事件流（按时间正序）
   * @param limit 最多取几条（缺省取词表 `contextMessages`，出厂 12）
   * @param lexicon 词表（缺省出厂词表；与 {@link InterjectionClassifier.classify} 注入同一份）
   * @returns 最近的对话文本（按时间正序；单条截断长度取词表 `contextChars`）
   */
  public static contextOf(
    events: readonly SessionEvent[],
    limit = defaultInterjectionLexicon.contextMessages,
    lexicon: InterjectionLexicon = defaultInterjectionLexicon,
  ): string[] {
    const out: string[] = [];
    for (let i = events.length - 1; i >= 0 && out.length < limit; i -= 1) {
      const event = events[i];
      if (event === undefined) continue;
      if (event.type !== 'user' && event.type !== 'assistant') continue;
      const content = InterjectionClassifier.contentOf(event.payload);
      if (content === '') continue;
      out.push(content.length > lexicon.contextChars ? content.slice(0, lexicon.contextChars) : content);
    }
    return out.reverse();
  }

  /**
   * 判定一条新消息与当前任务是否相关。
   * @param text 新消息文本（空串表示纯附件补充）
   * @param context 最近对话文本（{@link InterjectionClassifier.contextOf}）
   * @param lexicon 词表与旋钮（缺省出厂词表：`defaults/interjection.json` +
   *   `omniharness.json` 覆盖解析后的结果）
   * @returns 判定结果（related / reason / score）
   */
  public static classify(
    text: string,
    context: readonly string[],
    lexicon: InterjectionLexicon = defaultInterjectionLexicon,
  ): InterjectionDecision {
    const trimmed = text.trim();
    if (trimmed === '') {
      return { related: true, reason: 'attachment-only', score: 0 };
    }
    const lower = trimmed.toLowerCase();
    if (lexicon.interruptMarkers.some((marker) => lower.includes(marker))) {
      return { related: false, reason: 'interrupt-marker', score: 0 };
    }
    if (lexicon.relatedMarkers.some((marker) => lower.includes(marker))) {
      return { related: true, reason: 'related-marker', score: 0 };
    }
    if (lexicon.ackPattern.test(trimmed)) {
      return { related: true, reason: 'acknowledgement', score: 0 };
    }
    const mine = InterjectionClassifier.tokensOf(trimmed, lexicon);
    if (mine.size === 0) {
      // 全是标点/停用词：没有可判断的话题信息，按"相关"处理（宁可并入，不误杀在跑任务）。
      return { related: true, reason: 'acknowledgement', score: 0 };
    }
    const theirs = new Set<string>();
    for (const message of context) {
      for (const token of InterjectionClassifier.tokensOf(message, lexicon)) theirs.add(token);
    }
    let hit = 0;
    for (const token of mine) if (theirs.has(token)) hit += 1;
    const score = hit / mine.size;
    if (hit > 0 && score >= lexicon.overlapRatio) {
      return { related: true, reason: 'lexical-overlap', score };
    }
    return { related: false, reason: 'new-topic', score };
  }

  /**
   * 取事件 payload 的 content 文本（非字符串 / 缺失一律空串，绝不猜）。
   * @param payload 事件载荷
   * @returns 文本
   */
  private static contentOf(payload: unknown): string {
    if (payload === null || typeof payload !== 'object') return '';
    const content = (payload as { content?: unknown }).content;
    return typeof content === 'string' ? content.trim() : '';
  }

  /**
   * 把文本切成「中文双字 + 英文词」词元集合（停用词已剔除，停用词表来自词表）。
   *
   * 中文用双字切分而不是分词器：零依赖、对中英混排稳，且双字足以表达话题重合
   * （"测试/设置/接口"这类双字词命中率最高）。
   * @param text 原始文本
   * @param lexicon 词表（取 `stopTokens`）
   * @returns 词元集合（带前缀区分中文双字与英文词）
   */
  private static tokensOf(text: string, lexicon: InterjectionLexicon): Set<string> {
    const out = new Set<string>();
    const lower = text.toLowerCase();
    for (const word of lower.match(/[a-z0-9_./-]{2,}/g) ?? []) {
      if (!lexicon.stopTokens.has(word)) out.add('w:' + word);
    }
    const cjk = lower.replace(/[^\u4e00-\u9fff]+/g, ' ');
    for (const segment of cjk.split(/\s+/)) {
      for (let i = 0; i + 1 < segment.length; i += 1) {
        const bigram = segment.slice(i, i + 2);
        if (!lexicon.stopTokens.has(bigram)) out.add('c:' + bigram);
      }
    }
    return out;
  }
}
