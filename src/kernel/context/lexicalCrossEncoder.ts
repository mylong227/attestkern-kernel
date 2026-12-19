import type { RerankPort, RerankRequest } from '../../contracts/ports/context/rerankPort.ts';
import type { RetrievalHit } from '../../contracts/ports/retrieval/retrievalHit.ts';

/**
 * 轻量 cross-encoder 降级层（P1-F）：零模型、零网络的确定性词法精排器。
 *
 * 真正的 cross-encoder 是对 (query, doc) 对打分的模型（需推理资源、不可复现）；
 * 本实现是"无模型可用时"的可开关降级：对查询词与候选正文的词法重叠打分，
 * 完全确定性、逐字可审计。质量上限低于模型 cross-encoder，但优于纯向量序。
 *
 * 遵守 RerankPort 契约：保序保集（只用入参原对象）、异常/空查询回退原序。
 * 宿主可用真 cross-encoder 实现同端口替换本类。
 */
export class LexicalCrossEncoder implements RerankPort {
  public readonly name = 'lexical-cross-encoder';

  /** 查询截断上限（防超长查询放大打分开销）。 */
  private static readonly MAX_QUERY_CHARS = 400;
  /** 候选正文截断上限（与 modelReranker 一致，降低注入面）。 */
  private static readonly MAX_DOC_CHARS = 400;

  /** 精排一次候选；任何异常回退入参原序。 */
  public async rerank(request: RerankRequest): Promise<readonly RetrievalHit[]> {
    try {
      const terms = LexicalCrossEncoder.terms(request.query.slice(0, LexicalCrossEncoder.MAX_QUERY_CHARS));
      if (terms.length === 0 || request.hits.length <= 1) return request.hits;
      const scored = request.hits.map((hit, index) => ({
        hit,
        index,
        score: LexicalCrossEncoder.score(terms, hit),
      }));
      scored.sort((left, right) => right.score - left.score || left.index - right.index);
      return scored.map((item) => item.hit);
    } catch {
      return request.hits;
    }
  }

  /** 词法打分：命中词数 + 位置靠前奖励；未命中为 0。 */
  private static score(terms: readonly string[], hit: RetrievalHit): number {
    const text = hit.doc.text.slice(0, LexicalCrossEncoder.MAX_DOC_CHARS).toLowerCase();
    const set = new Set(LexicalCrossEncoder.terms(text));
    let hits = 0;
    for (const term of terms) if (set.has(term)) hits += 1;
    if (hits === 0) return 0;
    const coverage = hits / terms.length;
    const positionBonus = 1 / (1 + hit.doc.seq);
    return coverage + positionBonus * 0.01;
  }

  /**
   * 分词：ASCII 字母数字按连续块；CJK 按单字切分（中文无空格，整块匹配会让
   * "广州雨季" 无法命中查询 "广州"）。单字粒度召回更稳，靠覆盖度打分区分。
   */
  private static terms(text: string): readonly string[] {
    const lowered = text.toLowerCase();
    const ascii = lowered.match(/[a-z0-9]+/gu) ?? [];
    const cjk = lowered.match(/[\p{Script=Han}]/gu) ?? [];
    return [...ascii, ...cjk];
  }
}
