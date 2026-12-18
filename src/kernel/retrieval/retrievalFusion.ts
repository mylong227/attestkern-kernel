import type { RetrievalHit } from '../../contracts/ports/retrieval/retrievalHit.ts';
import { SemanticIndex } from '../context/semanticIndex.ts';

/**
 * 检索期多路融合：把 BM25 路、情境增强路、reranker 路等按 RRF 合成单一排序。
 *
 * RRF 算法复用 {@link SemanticIndex.rrfMerge} 单一真源（AGENTS §5：禁止第二份手写）——
 * 本类只负责「命中 → id 列表 → 融合 → 回映射原命中对象」的编排，不重写倒数排名公式。
 * 本类确定性、保集（融合不新增命中）、fail-closed（空路自动忽略）。
 */
export class RetrievalFusion {
  /** 缺省 RRF 常数（与 SemanticIndex 默认一致）。 */
  public static readonly DEFAULT_K = 60;

  /**
   * 检索期 trust/recency 加权（P1-F）：按每路信任档占比与相对新鲜度生成权重，
   * 不重索引。参考时刻取全部命中的最大 ts，保证同输入同输出（不读系统时钟）。
   * @returns 与输入路数等长的权重（0.5..1.75；未知信任档按 0.5 计）。
   */
  public static qualityWeights(lists: ReadonlyArray<readonly RetrievalHit[]>): readonly number[] {
    const all = lists.flat();
    const latest = all.reduce((max, hit) => Math.max(max, Date.parse(hit.doc.ts)), 0);
    return lists.map((hits) => {
      if (hits.length === 0) return 0.5;
      let trustScore = 0;
      let recencyScore = 0;
      for (const hit of hits) {
        trustScore += hit.doc.trust === 'trusted' ? 1 : hit.doc.trust === 'untrusted' ? 0 : 0.5;
        const stamp = Date.parse(hit.doc.ts);
        const ageDays = Number.isFinite(stamp) && latest >= stamp ? (latest - stamp) / 86_400_000 : 365;
        recencyScore += Math.exp(-Math.min(ageDays, 365) / 30);
      }
      return Math.max(0.5, Math.min(1.75,
        0.5 + 0.75 * (trustScore / hits.length) + 0.5 * (recencyScore / hits.length)));
    });
  }

  /**
   * 融合多路命中。
   * @param lists 各路命中（已按各路得分降序；内部按 doc.id 去重融合）。
   * @param weights 各路权重（长度不足补 1；缺省全 1）。
   * @param k RRF 常数，缺省 60。
   * @returns 融合后的命中（复用原对象，按融合分降序）。
   */
  public static merge(
    lists: ReadonlyArray<readonly RetrievalHit[]>,
    weights?: ReadonlyArray<number>,
    k: number = RetrievalFusion.DEFAULT_K,
  ): readonly RetrievalHit[] {
    const idLists = lists.map((hits) => hits.map((hit) => ({ id: hit.doc.id })));
    if (idLists.length === 0) return [];
    const mergedIds = SemanticIndex.rrfMerge(idLists, k, weights);
    // 建 id → 首个命中对象（保持对象身份，不重写 doc/score）；同一 doc 多路命中取首次出现。
    const byId = new Map<string, RetrievalHit>();
    for (const hits of lists) {
      for (const hit of hits) {
        if (!byId.has(hit.doc.id)) byId.set(hit.doc.id, hit);
      }
    }
    return mergedIds.map((id) => byId.get(id)).filter((hit): hit is RetrievalHit => hit !== undefined);
  }
}
