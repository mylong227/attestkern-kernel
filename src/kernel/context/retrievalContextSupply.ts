import type {
  RetrievalContextPolicy,
  RetrievalContextPort,
  RetrievalContextRequest,
  RetrievalSnippet,
} from '../../contracts/ports/context/retrievalContextPort.ts';
import { RETRIEVAL_SUPPLY_MARKER } from '../../contracts/ports/context/retrievalContextPort.ts';
import type { RetrievalHit } from '../../contracts/ports/retrieval/retrievalHit.ts';
import type { RetrievalPort } from '../../contracts/ports/retrieval.ts';
import type { BudgetDegradeSignal } from '../../contracts/ports/model/budgetDegrade.ts';
import type { ContentTrustTier } from '../../contracts/ports/security/trustTier.ts';
import type { QueryRewriterPort } from '../../contracts/ports/context/queryRewriterPort.ts';
import type { RerankPort } from '../../contracts/ports/context/rerankPort.ts';
import { PromptInjectionGuard } from '../security/promptInjectionGuard.ts';
import { log } from '../util/logger.ts';
import { KernelTexts } from '../util/kernelTexts.ts';
import { HarnessTexts } from '../util/harnessTexts.ts';
import { TaskQueryDeriver } from './taskQueryDeriver.ts';

/** 供给审计报告（机读；经 `RETRIEVAL_SUPPLY_MARKER` 前缀落事件日志，不进模型上下文）。 */
export interface RetrievalSupplyReport {
  /** 本步策略档位。 */
  readonly mode: 'off' | 'bm25';
  /** 派生查询字符数（0 = 无真实 user 文本，未检索）。 */
  readonly queryChars: number;
  /** 本步查询是否被改写器重写（M66；缺省 false）。 */
  readonly rewritten: boolean;
  /** 本步候选是否被精排器重排（M67；缺省 false；降档/关闭时 false）。 */
  readonly reranked: boolean;
  /** 检索返回的命中数。 */
  readonly searched: number;
  /** 实际注入的片段（id + 得分；文本不落审计——正文已在事件历史里）。 */
  readonly injected: readonly { readonly sourceDocId: string; readonly score: number }[];
  /** 注入守卫丢弃数（fail-closed 计数）。 */
  readonly droppedByGuard: number;
  /** 预算裁剪跳过数（单条放不进剩余预算即整条跳过，不截半文）。 */
  readonly skippedByBudget: number;
  /** 是否处于预算降档（maxSnippets 减半）。 */
  readonly degraded: boolean;
}

/** 供给器装配项。 */
export interface RetrievalContextSupplyOptions {
  /** 检索后端（组合根注入的 `RetrievalPort` 单例，与 `memory_search` 共用索引）。 */
  readonly retrieval: RetrievalPort;
  /** 供给策略（校验器解析后的运行时形状）。 */
  readonly policy: RetrievalContextPolicy;
  /** token 估算访问器（与压缩器共享同一 TokenEstimator 实例，消并行缓存栈）。 */
  readonly estimatorOf: (text: string) => number;
  /** 预算降档信号（可选）：越软阈值时 maxSnippets 减半。 */
  readonly budgetDegrade?: BudgetDegradeSignal | undefined;
  /**
   * 查询改写器（M66，可选）：检索前把多轮查询重写为自足查询（语义级）；
   * 缺省 undefined = 不改写（off）。失败回退由端口实现保证（fail-closed）。
   */
  readonly rewriter?: QueryRewriterPort | undefined;
  /**
   * 检索精排器（M67，可选）：守卫后候选语义精排再进预算裁剪；缺省 undefined = 不精排
   * （off）。失败回退原序由端口实现保证；预算降档时调用方语义 = 跳过精排（M63 联动）。
   */
  readonly reranker?: RerankPort | undefined;
  /**
   * 注入守卫弱证据阈值覆盖（可选，M40/工具面同款口径）：缺省用 `ToolOutputTrust` 内置
   * `memory` 档基线（=1）。装配层透传 `config.promptInjectionGuardThresholds`，
   * 保证「供给面」与「工具输出面」的弱证据灵敏度不漂移。
   */
  readonly thresholds?: Readonly<Partial<Record<ContentTrustTier, number>>> | undefined;
  /**
   * 审计出口（可选）：本步发生了可审计事件（有注入 / 有丢弃 / 有预算跳过）时回调一次；
   * 装配层接到 `recorder.system(encodeReport(report))`。off / 空转不回调（不写噪声事件）。
   * 回调失败 fail-soft（记日志，不连累已产出的片段）。
   */
  readonly audit?: ((report: RetrievalSupplyReport) => void) | undefined;
}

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
      const hits = this.options.retrieval.search(query, limit);
      // 查询回声/审计行排除（review-r5 P2-3）：查询派生自最近 user 消息，而它们自身已被
      // 索引——不过滤时用户刚说的话大概率占据 Top-1，白耗预算；M60 审计 JSON 行同理。
      const usable = RetrievalContextSupply.excludeEcho(hits, derived);
      const guarded = RetrievalContextSupply.dropFlagged(usable, this.options.thresholds);
      // M67 精排（可选）：守卫后语义精排再进预算裁剪；降档时跳过（M63 阶梯联动——
      // 降档语义是收敛预算，精排是一次模型调用，与降档方向相反）。
      const ranked =
        this.options.reranker === undefined || degraded
          ? guarded.kept
          : await this.options.reranker.rerank({ query, hits: guarded.kept });
      const clipped = RetrievalContextSupply.clipByBudget(
        ranked,
        policy.maxTokens,
        this.options.estimatorOf,
      );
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
          ranked.some((hit, index) => hit !== guarded.kept[index]),
        searched: hits.length,
        injected: snippets.map((snippet) => ({ sourceDocId: snippet.sourceDocId, score: snippet.score })),
        droppedByGuard: guarded.dropped,
        skippedByBudget: clipped.skipped,
        degraded,
      };
    } catch (error) {
      log.warn('context.retrievalSupply.fail', {
        reason: KernelTexts.get('retrievalContextSupply.supply.warn.1'),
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
          reason: KernelTexts.get('retrievalContextSupply.supply.warn.2'),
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
      const text = hit.doc.text;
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
    const kept: RetrievalHit[] = [];
    let dropped = 0;
    for (const hit of hits) {
      const scan = PromptInjectionGuard.scanForInjection(hit.doc.text, 'memory', thresholds);
      if (scan.blocked) {
        dropped += 1;
        continue;
      }
      kept.push(hit);
    }
    return { kept, dropped };
  }

  /**
   * token 预算裁剪：得分序遍历，放不进剩余预算的整条跳过（不截半文）。
   * @param hits 通过守卫的命中（得分序）。
   * @param maxTokens 注入 token 上界。
   * @param estimatorOf token 估算访问器。
   * @returns 预算内命中与跳过计数。
   */
  private static clipByBudget(
    hits: readonly RetrievalHit[],
    maxTokens: number,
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
      if (used + cost > maxTokens) {
        skipped += 1;
        continue;
      }
      used += cost;
      kept.push(hit);
    }
    return { kept, skipped };
  }
}
