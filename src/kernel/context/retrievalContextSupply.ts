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
   * 审计出口（可选）：本步发生了可审计事件（有注入 / 有丢弃 / 有预算跳过）时回调一次；
   * 装配层接到 `recorder.system(encodeReport(report))`。off / 空转不回调（不写噪声事件）。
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
    try {
      const query = TaskQueryDeriver.derive(request.events);
      if (query === '') {
        return [];
      }
      const degraded = this.options.budgetDegrade?.shouldDegrade === true;
      const limit = degraded ? Math.max(1, Math.floor(policy.maxSnippets / 2)) : policy.maxSnippets;
      const hits = this.options.retrieval.search(query, limit);
      const guarded = RetrievalContextSupply.dropFlagged(hits);
      const clipped = RetrievalContextSupply.clipByBudget(
        guarded.kept,
        policy.maxTokens,
        this.options.estimatorOf,
      );
      const snippets = clipped.kept.map((hit) => ({
        sourceDocId: hit.doc.id,
        score: hit.score,
        text: hit.doc.text,
        sourceCapability: 'untrusted-content' as const,
      }));
      const report: RetrievalSupplyReport = {
        mode: policy.mode,
        queryChars: query.length,
        searched: hits.length,
        injected: snippets.map((snippet) => ({ sourceDocId: snippet.sourceDocId, score: snippet.score })),
        droppedByGuard: guarded.dropped,
        skippedByBudget: clipped.skipped,
        degraded,
      };
      if (snippets.length > 0 || guarded.dropped > 0 || clipped.skipped > 0) {
        this.options.audit?.(report);
      }
      return snippets;
    } catch (error) {
      log.warn('context.retrievalSupply.fail', {
        reason: KernelTexts.get('retrievalContextSupply.supply.warn.1'),
        detail: error instanceof Error ? error.message : String(error),
      });
      return [];
    }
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
   * 注入守卫扫描：命中即丢弃并计数（fail-closed，与 M40 记忆准入同型）。
   * @param hits 检索命中。
   * @returns 通过扫描的命中与丢弃计数。
   */
  private static dropFlagged(hits: readonly RetrievalHit[]): {
    readonly kept: readonly RetrievalHit[];
    readonly dropped: number;
  } {
    const kept: RetrievalHit[] = [];
    let dropped = 0;
    for (const hit of hits) {
      const scan = PromptInjectionGuard.scanForInjection(hit.doc.text, 'memory');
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
