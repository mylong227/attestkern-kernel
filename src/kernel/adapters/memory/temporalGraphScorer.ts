import type { TemporalFactCard } from './temporalFactCard.ts';

/** 主语重合度权重。 */
const SUBJECT_WEIGHT = 0.4;
/** 谓词重合度权重。 */
const PREDICATE_WEIGHT = 0.3;
/** 宾语重合度权重。 */
const OBJECT_WEIGHT = 0.3;
/** 拉丁词/数字 token 模式（刻意保留单字符词，见 `tokensOf`）。 */
const LATIN_TOKEN = /[\p{Script=Latin}\p{N}_]+/gu;
/** CJK token 模式（单字 + 二元组）。 */
const CJK_TOKEN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]+/gu;

/**
 * 图召回打分器：查询 token 与事实卡 s/p/o 的确定性重合计分与同分排序。
 *
 * 无状态纯策略：不读写图索引，同一输入恒得同一得分与顺序。
 */
export class TemporalGraphScorer {
  /**
   * 文本 → 打分 token（拉丁词含单字符、数字；CJK 单字 + 二元组）。
   *
   * 与 `Bm25Index.tokenize` 的差异（有意）：**保留单字符拉丁词**——实体名 `C` / `R` 属正常存在，
   * 而 BM25 侧丢弃 <2 字符词，图能补上这一类召回（见集成判据「BM25 漏但图命中」）。
   * @param text 待分词的文本。
   * @returns token 数组（保留重复，仅用于集合化打分）。
   */
  public tokensOf(text: string): readonly string[] {
    const lower = text.toLowerCase();
    const tokens: string[] = [];
    for (const match of lower.matchAll(LATIN_TOKEN)) {
      const word = match[0];
      if (word !== undefined) {
        tokens.push(word);
      }
    }
    for (const match of lower.matchAll(CJK_TOKEN)) {
      // matchAll 的每个命中都有完整匹配串（match[0]）；断言替代 `?? ''` 的不可达分支。
      const chars = Array.from(match[0]!);
      for (let index = 0; index < chars.length; index += 1) {
        // index < chars.length，下标必命中；断言替代 `continue` 的不可达分支。
        const char = chars[index]!;
        tokens.push(char);
        const next = chars[index + 1];
        if (next !== undefined) {
          tokens.push(char + next);
        }
      }
    }
    return tokens;
  }

  /**
   * 图的确定性打分：主语 0.4 + 谓词 0.3 + 宾语 0.3。
   * @param queryTokens 查询 token 集。
   * @param card 事实卡。
   * @returns 0..1 的图得分。
   */
  public score(queryTokens: ReadonlySet<string>, card: TemporalFactCard): number {
    return (
      SUBJECT_WEIGHT * this.overlap(queryTokens, card.subject) +
      PREDICATE_WEIGHT * this.overlap(queryTokens, card.predicate) +
      OBJECT_WEIGHT * this.overlap(queryTokens, card.object)
    );
  }

  /**
   * 事实 id 的确定性序（同分排序用；不用 `localeCompare`，避免环境 locale 影响）。
   * @param left 左 id。
   * @param right 右 id。
   * @returns 比较结果。
   */
  public compareIds(left: string, right: string): number {
    if (left === right) {
      return 0;
    }
    return left < right ? -1 : 1;
  }

  /**
   * 查询 token 集与某槽位实体的重合度（Dice 系数）。
   * @param queryTokens 查询 token 集。
   * @param entity 归一化实体（s/p/o 之一）。
   * @returns 0..1 的重合度；任一侧无 token 时为 0。
   */
  private overlap(queryTokens: ReadonlySet<string>, entity: string): number {
    const entityTokens = new Set(this.tokensOf(entity));
    if (queryTokens.size === 0 || entityTokens.size === 0) {
      return 0;
    }
    let shared = 0;
    for (const token of queryTokens) {
      if (entityTokens.has(token)) {
        shared += 1;
      }
    }
    return (2 * shared) / (queryTokens.size + entityTokens.size);
  }
}
