/**
 * LongMemEval-S 离线代理评测（2026-10-22，P2-7 第二片）。
 *
 * 不是官方 LongMemEval-S 的模型判分复刻，而是**本地可复核的检索命中代理**：
 * 给定 case 的事实池与问题，用真实 `LongTermMemoryPort.recall` 取 top-k，再看答案文本是否
 * 出现在召回内容中，报告 recall@k / MRR / 按 case 明细。规模小、可重复、零网络。
 *
 * 注入模式（M62）：同一 case 池改走**推入式供给**（`RetrievalContextSupply`，M60 编排）——
 * 事实先索进会话检索后端，再按 M60 预算（maxSnippets/maxTokens）供给，断言答案文本可及。
 * 拉取式口径（`score`）不动；注入口径衡量「预算内供给的召回质量」。
 */
import type { RetrievalPort } from '../../contracts/ports/retrieval.ts';
import type { QueryRewriterPort } from '../../contracts/ports/context/queryRewriterPort.ts';
import type { RerankPort } from '../../contracts/ports/context/rerankPort.ts';
import { RetrievalContextSupply } from '../context/retrievalContextSupply.ts';
import { eventFactory } from '../core/eventFactory.ts';

export interface LongMemEvalFact {
  /** 事实文本。 */
  readonly text: string;
  /** 信任标注（可选）。 */
  readonly trust?: 'trusted' | 'untrusted' | undefined;
}

/** 一条评测用例。 */
export interface LongMemEvalCase {
  /** 用例 id。 */
  readonly id: string;
  /** 问题/查询。 */
  readonly question: string;
  /** 期望答案（用于命中判定，不做语义等价）。 */
  readonly answer: string;
  /** 事实池。 */
  readonly facts: readonly LongMemEvalFact[];
}

/** 单 case 结果。 */
export interface LongMemEvalCaseResult {
  /** 用例 id。 */
  readonly id: string;
  /** 是否 top-k 命中答案。 */
  readonly hit: boolean;
  /** 首次命中的 rank（1-based；未命中为 null）。 */
  readonly rank: number | null;
  /** 实际召回的文本。 */
  readonly retrieved: readonly string[];
}

/** 汇总结果。 */
export interface LongMemEvalReport {
  /** 用例数。 */
  readonly cases: number;
  /** 命中数。 */
  readonly hits: number;
  /** recall@k。 */
  readonly recallAtK: number;
  /** 平均倒数排名（未命中按 0）。 */
  readonly mrr: number;
  /** 逐 case 明细。 */
  readonly results: readonly LongMemEvalCaseResult[];
}

/** LongMemEval 代理评分器。 */
export class LongMemEval {
  /**
   * 评一组 case。
   * @param cases 用例。
   * @param recall 检索函数（真实记忆端口）。
   * @param k top-k。
   * @param trustedOnly 只保留可信事实（按 `fact.trust` 元数据；需检索返回事实）。
   * @returns 报告。
   */
  public static async score(
    cases: readonly LongMemEvalCase[],
    recall: (query: string, k: number) => Promise<readonly { text: string; trust?: string }[]>,
    k: number,
    trustedOnly = false,
  ): Promise<LongMemEvalReport> {
    const results: LongMemEvalCaseResult[] = [];
    for (const testCase of cases) {
      const retrievedRaw = await recall(testCase.question, k);
      const retrieved = retrievedRaw
        .filter((fact) => !trustedOnly || fact.trust !== 'untrusted')
        .map((fact) => fact.text);
      const answer = LongMemEval.normalize(testCase.answer);
      const rankIndex = retrieved.findIndex((text) => LongMemEval.normalize(text).includes(answer));
      results.push({
        id: testCase.id,
        hit: rankIndex >= 0,
        rank: rankIndex >= 0 ? rankIndex + 1 : null,
        retrieved,
      });
    }
    const hits = results.filter((result) => result.hit).length;
    const mrr =
      results.length === 0
        ? 0
        : results.reduce((sum, result) => sum + (result.rank === null ? 0 : 1 / result.rank), 0) /
          results.length;
    return {
      cases: results.length,
      hits,
      recallAtK: results.length === 0 ? 0 : hits / results.length,
      mrr,
      results,
    };
  }

  /**
   * 归一化（小写、压缩空白；不做语义/词干）。
   * @param text 原文。
   * @returns 归一化文本。
   */
  private static normalize(text: string): string {
    return text.toLowerCase().replace(/\s+/gu, ' ').trim();
  }

  /**
   * 注入模式评分（M62）：事实索进**独立**检索后端（每 case 一个，杜绝跨 case 串扰），
   * 经 `RetrievalContextSupply` 按预算供给，断言答案文本出现在注入片段中。
   * @param cases 用例（与 {@link score} 同一 case 池）。
   * @param newRetrieval 检索后端工厂（每 case 调一次，返回空索引；由调用方注入后端实现）。
   * @param maxSnippets 单次供给条数上界。
   * @param maxTokens 供给 token 上界。
   * @param estimatorOf token 估算访问器（默认 chars/4 的确定性口径；评测口径恒定即可对比）。
   * @returns 报告（含预算档位，供预算 vs recall@k 曲线）。
   */
  public static async scoreInjection(
    cases: readonly LongMemEvalCase[],
    newRetrieval: () => RetrievalPort,
    maxSnippets: number,
    maxTokens: number,
    estimatorOf: (text: string) => number = (text) => Math.ceil(text.length / 4),
    rewriter?: QueryRewriterPort,
    reranker?: RerankPort,
  ): Promise<LongMemEvalInjectionReport> {
    const results: LongMemEvalCaseResult[] = [];
    for (const testCase of cases) {
      const retrieval = newRetrieval();
      testCase.facts.forEach((fact, i) => {
        retrieval.index({
          id: `${testCase.id}-${String(i)}`,
          sessionId: testCase.id,
          seq: i,
          role: 'user',
          text: fact.text,
          ts: '1970-01-01T00:00:00.000Z',
        });
      });
      const supply = new RetrievalContextSupply({
        retrieval,
        policy: {
          mode: 'bm25',
          maxSnippets,
          maxTokens,
          rewriter: rewriter !== undefined ? 'model' : 'off',
          rerank: reranker !== undefined ? 'model' : 'off',
        },
        estimatorOf,
        ...(rewriter !== undefined ? { rewriter } : {}),
        ...(reranker !== undefined ? { reranker } : {}),
      });
      // 供给查询派生自「最近真实 user 消息」：经 eventFactory 单一真源构造（review-r5 P2-9，
      // 不再手拼事件形状）。
      const events = [eventFactory.user(testCase.id, testCase.question)];
      const snippets = await supply.supply({ events });
      const answer = LongMemEval.normalize(testCase.answer);
      const rankIndex = snippets.findIndex((snippet) =>
        LongMemEval.normalize(snippet.text).includes(answer),
      );
      results.push({
        id: testCase.id,
        hit: rankIndex >= 0,
        rank: rankIndex >= 0 ? rankIndex + 1 : null,
        retrieved: snippets.map((snippet) => snippet.text),
      });
    }
    const hits = results.filter((result) => result.hit).length;
    const mrr =
      results.length === 0
        ? 0
        : results.reduce((sum, result) => sum + (result.rank === null ? 0 : 1 / result.rank), 0) /
          results.length;
    return {
      cases: results.length,
      hits,
      recallAtK: results.length === 0 ? 0 : hits / results.length,
      mrr,
      results,
      budget: { maxSnippets, maxTokens },
    };
  }
}

/** 注入模式汇总（M62）：拉取式报告 + 预算档位（供预算 vs recall@k 曲线）。 */
export interface LongMemEvalInjectionReport extends LongMemEvalReport {
  /** 本轮供给预算档位。 */
  readonly budget: { readonly maxSnippets: number; readonly maxTokens: number };
}
