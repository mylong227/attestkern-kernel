import type { RetrievalAblationCase } from '../../contracts/ports/retrieval/retrievalAblationCase.ts';
import type { RetrievalAblationLayer } from '../../contracts/ports/retrieval/retrievalAblationLayer.ts';
import type { RetrievalAblationReport } from '../../contracts/ports/retrieval/retrievalAblationReport.ts';
import type { RetrievalAblationRow } from '../../contracts/ports/retrieval/retrievalAblationRow.ts';
import type { RetrievalHit } from '../../contracts/ports/retrieval/retrievalHit.ts';
import type { GateCandidate } from '../../contracts/ports/retrieval/gateCandidate.ts';
import type { RetrievalGatePolicy } from '../../contracts/ports/retrieval/retrievalGatePolicy.ts';
import { ContextualPrefixBuilder } from '../../foundation/contextualPrefixBuilder.ts';
import { RetrievalFusion } from './retrievalFusion.ts';
import { RetrievalPoisoningGate } from '../util/retrievalPoisoningGate.ts';

/**
 * 检索增强逐层消融评测：对同一批 case 依次计算 raw → contextual → fused → gated 四层的
 * recall@k / MRR / 注入字符数 / 丢弃数，用于「增强是否真的提升、闸门拦了多少」的机读证据。
 *
 * 判命中口径与 `LongMemEval` 一致：答案锚文本（小写化后）出现在 top-k 任一召回文本中即命中。
 * 全程纯逻辑、零网络；注入字符只是 token 代理口径（字符数），不冒充 tokenizer 真值。
 */
export class RetrievalAblation {
  /** 依次计算的层（顺序即叠加顺序）。 */
  public static readonly LAYERS: readonly RetrievalAblationLayer[] = ['raw', 'contextual', 'fused', 'gated'];

  /** 跑一组 case 的逐层消融。 */
  public static evaluate(
    cases: readonly RetrievalAblationCase[],
    k = 5,
    policy: RetrievalGatePolicy = RetrievalPoisoningGate.DEFAULT_POLICY,
    nowMs: number = Date.now(),
  ): RetrievalAblationReport {
    const rows = RetrievalAblation.LAYERS.map((layer) =>
      RetrievalAblation.evaluateLayer(cases, layer, k, policy, nowMs),
    );
    return { k, rows };
  }

  private static evaluateLayer(
    cases: readonly RetrievalAblationCase[],
    layer: RetrievalAblationLayer,
    k: number,
    policy: RetrievalGatePolicy,
    nowMs: number,
  ): RetrievalAblationRow {
    let hits = 0;
    let rr = 0;
    let ndcg = 0;
    const perCaseChars: number[] = [];
    let injectedChars = 0;
    let dropped = 0;
    for (const testCase of cases) {
      let ranked = RetrievalAblation.rankFor(testCase, layer, k, policy, nowMs);
      dropped += RetrievalAblation.dropCountOf(testCase, layer, policy, nowMs);
      ranked = ranked.slice(0, k);
      const caseChars = ranked.reduce((sum, hit) => sum + hit.doc.text.length, 0);
      injectedChars += caseChars;
      perCaseChars.push(caseChars);
      const answer = RetrievalAblation.normalize(testCase.answer);
      const rankIndex = ranked.findIndex((hit) => RetrievalAblation.normalize(hit.doc.text).includes(answer));
      if (rankIndex >= 0) {
        hits += 1;
        rr += 1 / (rankIndex + 1);
        ndcg += 1 / Math.log2(rankIndex + 2);
      }
    }
    const total = cases.length;
    return {
      layer,
      hits,
      cases: total,
      recallAtK: total === 0 ? 0 : hits / total,
      mrr: total === 0 ? 0 : rr / total,
      ndcgAtK: total === 0 ? 0 : ndcg / total,
      p95InjectedChars: RetrievalAblation.percentile95(perCaseChars),
      injectedChars,
      dropped,
    };
  }

  /** 按层得到该 case 的排序命中。 */
  private static rankFor(
    testCase: RetrievalAblationCase,
    layer: RetrievalAblationLayer,
    k: number,
    policy: RetrievalGatePolicy,
    nowMs: number,
  ): readonly RetrievalHit[] {
    const base = testCase.lists[0] ?? [];
    if (layer === 'raw') return base;
    if (layer === 'contextual') {
      return base.map((hit) => ({
        doc: { ...hit.doc, text: ContextualPrefixBuilder.withContext(hit.doc) },
        score: hit.score,
      }));
    }
    const fused = RetrievalFusion.merge(testCase.lists, undefined, RetrievalFusion.DEFAULT_K);
    if (layer === 'fused') return fused;
    // gated：先闸门过滤 id，再从融合结果中剔除（复用闸门单一真源）。
    const candidates: readonly GateCandidate[] = testCase.candidates ??
      base.map((hit) => ({ id: hit.doc.id, text: hit.doc.text }));
    const keep = new Set(RetrievalPoisoningGate.keepIds(candidates, policy, nowMs));
    return fused.filter((hit) => keep.has(hit.doc.id)).slice(0, Math.max(k, fused.length));
  }

  /** 统计该层被闸门丢弃的候选数（仅 gated 层非零）。 */
  private static dropCountOf(
    testCase: RetrievalAblationCase,
    layer: RetrievalAblationLayer,
    policy: RetrievalGatePolicy,
    nowMs: number,
  ): number {
    if (layer !== 'gated') return 0;
    const candidates: readonly GateCandidate[] = testCase.candidates ??
      (testCase.lists[0] ?? []).map((hit) => ({ id: hit.doc.id, text: hit.doc.text }));
    const verdicts = RetrievalPoisoningGate.screen(candidates, policy, nowMs);
    return verdicts.filter((verdict) => !verdict.keep).length;
  }

  /** 最近秩 p95（确定性：排序取 ceil(0.95n)-1，空集为 0）。 */
  private static percentile95(values: readonly number[]): number {
    if (values.length === 0) return 0;
    const sorted = [...values].sort((left, right) => left - right);
    return sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)] ?? 0;
  }

  private static normalize(text: string): string {
    return text.trim().toLowerCase();
  }
}
