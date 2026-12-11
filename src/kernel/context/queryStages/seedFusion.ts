/**
 * 种子融合阶段（C7 拆分，2026-10-02；G19 收敛，2026-10-03）：BM25 ∪ 频域共振 → 扩散重启向量。
 *
 * 从 `ContextEngine.query` 原样迁出（逻辑逐字等价，仅结构化入参/出参）。
 * 两路信号各自归一化加权：BM25 0.6 / 共振 0.4（同符号取 max）。
 */
import { eigenSpectrum, RESONANCE_BINS } from '../../util/eigenspectrum.ts';
import type { ScoredId } from './candidateSearch.ts';
import type { SeedCorpusView } from "./seedFusion/seedCorpusView.ts";
export type { SeedCorpusView } from "./seedFusion/seedCorpusView.ts";
export type { SeedFusionOptions } from "./seedFusion/seedFusionOptions.ts";
export type { SeedFusionResult } from "./seedFusion/seedFusionResult.ts";

import type { SeedFusionOptions } from "./seedFusion/seedFusionOptions.ts";

import type { SeedFusionResult } from "./seedFusion/seedFusionResult.ts";

/**
 * 种子融合阶段：三路符号信号并集 + 加权成种子。
 */
export class SeedFusion {
  /**
   * 融合 BM25 / 频域共振两路符号信号。
   *
   * @param corpus 语料切片。
   * @param q 原始查询（共振探针的输入）。
   * @param options 选项（symK 预算）。
   * @param bm25SymHits 符号路 BM25 命中（搜索阶段产物）。
   * @returns 符号并集与种子分数。
   */
  public static fuse(
    corpus: SeedCorpusView,
    q: string,
    options: SeedFusionOptions,
    bm25SymHits: readonly ScoredId[],
  ): SeedFusionResult {
    // 燧-3 频域召回：把查询映射成频谱探针，与每个符号本征谱共振，取 Top-K 符号。
    // 与 BM25（词袋/时域）代数互补——频率偏移、字符分布差异可被频域捕获。
    const probe = eigenSpectrum.eigenSpectrum(q, RESONANCE_BINS);
    const resHits: Array<{ id: number; score: number }> = [];
    for (let i = 0; i < corpus.symbolSpectra.length; i++) {
      const sp = corpus.symbolSpectra[i];
      if (sp === undefined) continue;
      const sc = eigenSpectrum.resonance(sp, probe);
      if (sc > 1e-4) resHits.push({ id: i, score: sc });
    }
    resHits.sort((a, b) => b.score - a.score);
    const resSymIds = new Set(resHits.slice(0, options.symK * 2).map((h) => h.id));

    // BM25 符号 ∪ 共振符号（并集 → 作为图扩散的种子）。
    const symIdSet = new Set<number>();
    for (const h of bm25SymHits) symIdSet.add(h.id);
    for (const id of resSymIds) symIdSet.add(id);

    // 种子分数：BM25 / 共振 各自归一化后加权，作为 PageRank 重启向量。
    let bm25Max = 0;
    for (const h of bm25SymHits) bm25Max = Math.max(bm25Max, h.score);
    let resMax = 0;
    for (const h of resHits) resMax = Math.max(resMax, h.score);
    const seed = new Map<number, number>();
    for (const h of bm25SymHits) {
      if (bm25Max > 0) seed.set(h.id, (h.score / bm25Max) * 0.6);
    }
    for (const h of resHits) {
      // resHits 非空时按 >1e-4 阈值收集，resMax 必 >0；空集合不进循环 ⇒ 假支不可达。
      /* v8 ignore next 1 */
      const norm = resMax > 0 ? h.score / resMax : 0;
      const cur = seed.get(h.id) ?? 0;
      seed.set(h.id, Math.max(cur, norm * 0.4));
    }
    return { symIdSet, seed };
  }
}
