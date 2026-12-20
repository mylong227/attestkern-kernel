import type {
RetrievalContextPort,
RetrievalContextRequest,
RetrievalSnippet
} from '../../contracts/ports/context/retrievalContextPort.ts';
import { RETRIEVAL_SUPPLY_MARKER } from '../../contracts/ports/context/retrievalContextPort.ts';
import type { RetrievalHit } from '../../contracts/ports/retrieval/retrievalHit.ts';
import type { GateCandidate } from '../../contracts/ports/retrieval/gateCandidate.ts';
import type { ContentTrustTier } from '../../contracts/ports/security/trustTier.ts';
import { ContextualPrefixBuilder } from '../retrieval/contextualPrefixBuilder.ts';
import { RetrievalFusion } from '../retrieval/retrievalFusion.ts';
import { RetrievalPoisoningGate } from '../retrieval/retrievalPoisoningGate.ts';
import { HarnessTexts } from '../util/harnessTexts/harnessTexts.ts';
import { log } from '../util/logger.ts';
import type { RetrievalSupplyReport } from "./retrievalContextSupply/retrievalSupplyReport.ts";
import { TaskQueryDeriver } from '../../foundation/taskQueryDeriver.ts';
export type { RetrievalContextSupplyOptions } from "./retrievalContextSupply/retrievalContextSupplyOptions.ts";
export type { RetrievalSupplyReport } from "./retrievalContextSupply/retrievalSupplyReport.ts";

import type { RetrievalContextSupplyOptions } from "./retrievalContextSupply/retrievalContextSupplyOptions.ts";

/**
 * 检索供给编排（M60）：把会话历史检索从「模型主动拉取」升级为「内核按预算推入」。
 *
 * 职责单一：派生查询 → 后端检索 → 注入守卫扫描（fail-closed 丢弃）→ token 预算裁剪 →
 * 降档联动。**不负责渲染与注入**——片段由 `StepContextBuilder` 并入唯一 system 尾消息
 * （前缀缓存不变量）；本类也不写事件日志（审计经可选 `audit` 出口由装配层接线）。
 *
 * 安全语义：片段一律标 `untrusted-content`（会话历史混合工具输出与文件内容），
 * 每条过 `PromptInjectionGuard`（M40 记忆治理同款守卫，`memory` 档阈值=1 最严——
 * 供给面是把历史重新灌回注意力，宁可错杀；拉取式 `memory_search` 仍是兜底）。
 */
export class RetrievalContextSupply implements RetrievalContextPort {
  public readonly name = 'retrieval-context';

  /** 装配项。 */
  private readonly options: RetrievalContextSupplyOptions;

  /**
   * @param options 检索后端、策略、估算访问器与可选降档/审计出口。
   */
  public constructor(options: RetrievalContextSupplyOptions) {
    this.options = options;
  }

  /**
   * 供给一次检索片段（端口实现；确定性：同输入同输出）。
   *
   * 失败降档：查询派生 / 检索 / 扫描任一异常 → 空数组 + 结构化日志，绝不抛错上抛
   * （上下文增强不得阻断主流程，`StepContextBuilder` 同款纪律）。
   * @param request 供给请求（会话事件日志）。
   * @returns 按预算裁剪后的片段（off / 无查询 / 无命中 / 失败时为空数组）。
   */
  public async supply(request: RetrievalContextRequest): Promise<readonly RetrievalSnippet[]> {
    const policy = this.options.policy;
    if (policy.mode === 'off') {
      return [];
    }
    let report: RetrievalSupplyReport;
    let snippets: RetrievalSnippet[];
    try {
      // 预派生查询直传时跳过重复扫描（每步事件日志 O(n) 三扫 → 二扫的收口点）；
      // 缺省仍由实现从 events 派生（端口口径不变，独立调用方零感知）。
      const derived = request.query ?? TaskQueryDeriver.derive(request.events);
      if (derived === '') {
        return [];
      }
      const degraded = this.options.budgetDegrade?.shouldDegrade === true;
      // M66 查询改写（可选）：语义级重写为自足查询；端口实现保证 fail-closed 回退原查询。
      // 降档时跳过（P2-4 联动口径一致：降档语义是收敛预算，改写与精排同为一次模型调用）。
      const rewrite =
        this.options.rewriter === undefined || degraded
          ? { query: derived, source: 'skipped' as const }
          : await this.options.rewriter.rewrite({ query: derived, events: request.events });
      const query = rewrite.query;
      const limit = degraded ? Math.max(1, Math.floor(policy.maxSnippets / 2)) : policy.maxSnippets;
      const ports = [this.options.retrieval, ...(this.options.additionalRetrievals ?? [])];
      const rawLists = ports.map((port) => port.search(query, limit));
      let searched = 0;
      let droppedByGuard = 0;
      const guardedLists: RetrievalHit[][] = [];
      for (const hits of rawLists) {
        searched += hits.length;
        // 查询回声/审计行排除：查询来自最近 user 消息，先剥情境前缀再比较，避免回声占满预算。
        const usable = RetrievalContextSupply.excludeEcho(hits, derived);
        const guarded = RetrievalContextSupply.dropFlagged(usable, this.options.thresholds);
        droppedByGuard += guarded.dropped;
        guardedLists.push([...guarded.kept]);
      }
      // 多路检索经内核唯一 RRF 真源融合；单路保持原序。
      const candidates = guardedLists.length > 1
        ? RetrievalFusion.merge(guardedLists, RetrievalFusion.qualityWeights(guardedLists))
        : guardedLists[0] ?? [];
      // 精排端口只提供次序，正文及元数据以守卫通过的候选为准。
      const reranker = degraded ? undefined : this.options.reranker;
      const eligible = new Map(candidates.map((hit) => [hit.doc.id, hit]));
      const ranked = reranker === undefined ? candidates :
        (await reranker.rerank({ query, hits: structuredClone(candidates) }))
          .map((hit) => eligible.get(hit.doc.id))
          .filter((hit): hit is RetrievalHit => hit !== undefined);
      const finalOrder = reranker === undefined ? candidates :
        RetrievalFusion.merge([candidates, [...new Set(ranked)]], [1, 2], RetrievalFusion.DEFAULT_K);
      const clipped = RetrievalContextSupply.clipByBudget(finalOrder, policy.maxTokens, limit, this.options.estimatorOf);
      snippets = clipped.kept.map((hit) => ({
        sourceDocId: hit.doc.id,
        score: hit.score,
        text: hit.doc.text,
        sourceCapability: 'injected-untrusted' as const,
      }));
      report = {
        mode: policy.mode,
        queryChars: query.length,
        rewritten: rewrite.source === 'model' && query !== derived,
        // reranked 口径（review-r6 P2-2）：**序确实变化**才 true——精排器被调用但回退原序
        // （不可解析/单候选直通）不算「被精排」。
        reranked:
          this.options.reranker !== undefined &&
          !degraded &&
          ranked.some((hit, index) => hit !== candidates[index]),
        searched,
        injected: snippets.map((snippet) => ({ sourceDocId: snippet.sourceDocId, score: snippet.score })),
        droppedByGuard,
        skippedByBudget: clipped.skipped,
        degraded,
      };
    } catch (error) {
      log.warn('context.retrievalSupply.fail', {
        reason: `检索供给失败，本步跳过（fail-closed，不阻断主流程）`,
        detail: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
    // 审计出口在 try 外（review-r5 P2-2）：回调异常不得连累已产出的片段（fail-soft 记日志）。
    if (snippets.length > 0 || report.droppedByGuard > 0 || report.skippedByBudget > 0) {
      try {
        this.options.audit?.(report);
      } catch (error) {
        log.warn('context.retrievalSupply.auditFail', {
          reason: `检索供给审计回调失败（fail-soft，片段不受影响）`,
          detail: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return snippets;
  }

  /**
   * 供给报告编码为审计事件正文（`MARKER + 空格 + JSON`；投影侧按标记剔除）。
   * @param report 供给报告。
   * @returns 事件日志正文。
   */
  public static encodeReport(report: RetrievalSupplyReport): string {
    return `${RETRIEVAL_SUPPLY_MARKER} ${JSON.stringify(report)}`;
  }

  /**
   * 片段渲染为尾消息文本（`StepContextBuilder` 并入唯一 system 尾消息用）。
   *
   * 多行片段压成单行（尾消息是给模型的回忆参考，不是原文重放）；空集返回 null
   * （调用方据此跳过注入，前缀字节不变）。
   * @param snippets 供给片段（得分序）。
   * @returns 尾消息文本；无片段时为 null。
   */
  public static renderTail(snippets: readonly RetrievalSnippet[]): string | null {
    if (snippets.length === 0) {
      return null;
    }
    const lines = snippets.map(
      (snippet) => `- (${snippet.score.toFixed(3)}) ${snippet.text.replace(/\s+/gu, ' ').trim()}`,
    );
    return [HarnessTexts.runtime('retrievalSupplyHeader'), ...lines].join('\n');
  }

  /**
   * 查询回声/审计行排除：文档正文就是查询来源行（用户刚说的话）或 M60 审计 JSON 行时剔除。
   * @param hits 检索命中。
   * @param query 派生查询文本（`\n` 拼接的 user 消息）。
   * @returns 非回声命中（保序）。
   */
  private static excludeEcho(hits: readonly RetrievalHit[], query: string): readonly RetrievalHit[] {
    const queryLines = new Set(
      query
        .split('\n')
        .map((line) => line.toLowerCase().replace(/\s+/gu, ' ').trim())
        .filter((line) => line !== ''),
    );
    return hits.filter((hit) => {
      const text = ContextualPrefixBuilder.strip(hit.doc.text).trimStart();
      if (text.startsWith(RETRIEVAL_SUPPLY_MARKER)) {
        return false;
      }
      const normalized = text.toLowerCase().replace(/\s+/gu, ' ').trim();
      return !queryLines.has(normalized);
    });
  }

  /**
   * 注入守卫扫描：命中即丢弃并计数（fail-closed，与 M40 记忆准入同型）。
   * 阈值覆盖透传装配层配置（review-r5 P2-4）：供给面与工具输出面的弱证据灵敏度同源。
   * @param hits 检索命中。
   * @param thresholds 弱证据阈值覆盖（可 undefined = 内置基线）。
   * @returns 通过扫描的命中与丢弃计数。
   */
  private static dropFlagged(
    hits: readonly RetrievalHit[],
    thresholds?: Readonly<Partial<Record<ContentTrustTier, number>>> | undefined,
  ): {
    readonly kept: readonly RetrievalHit[];
    readonly dropped: number;
  } {
    const candidates: GateCandidate[] = hits.map((hit) => ({
      id: hit.doc.id,
      text: hit.doc.text,
      ...(hit.doc.trust !== undefined ? { trust: hit.doc.trust } : {}),
      ...(hit.doc.expiresAt !== undefined ? { expiresAt: hit.doc.expiresAt } : {}),
      ...(hit.doc.tombstonedAt !== undefined ? { tombstonedAt: hit.doc.tombstonedAt } : {}),
    }));
    const verdicts = RetrievalPoisoningGate.screen(candidates, {
      ...RetrievalPoisoningGate.DEFAULT_POLICY,
      ...(thresholds !== undefined ? { thresholds } : {}),
    });
    return {
      kept: hits.filter((_hit, index) => verdicts[index]?.keep === true),
      dropped: verdicts.filter((verdict) => !verdict.keep).length,
    };
  }

  /** 融合后按全局条数和 token 双重预算整条选取。 */
  private static clipByBudget(
    hits: readonly RetrievalHit[],
    maxTokens: number,
    limit: number,
    estimatorOf: (text: string) => number,
  ): {
    readonly kept: readonly RetrievalHit[];
    readonly skipped: number;
  } {
    const kept: RetrievalHit[] = [];
    let skipped = 0;
    let used = 0;
    for (const hit of hits) {
      const cost = estimatorOf(hit.doc.text);
      if (kept.length >= limit || used + cost > maxTokens) {
        skipped += 1;
        continue;
      }
      used += cost;
      kept.push(hit);
    }
    return { kept, skipped };
  }
}
