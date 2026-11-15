import type { ModelMessage } from '../../contracts/ports/model/model.ts';
import type { ToolDefinition } from '../../contracts/ports/tool/tool.ts';
import type { CompactionState } from '../../contracts/ports/context/compactionState.ts';
import type { ScratchpadPort } from '../../contracts/ports/memory/scratchpad.ts';
import type { SpillPort } from '../../contracts/ports/memory/spill.ts';
import { TokenEstimator, type TokenAccountableMessage } from './tokenEstimator.ts';
import { ContextImageBudget } from './contextImageBudget.ts';
import type { TokenEstimatorCalibrator } from './tokenEstimatorCalibrator.ts';
import { DeterministicCompressor } from './deterministicCompressor.ts';
import { ToolRoundSanitizer } from '../util/toolRoundSanitizer.ts';
import { log } from '../util/logger.ts';
import { ErrorMessage } from '../util/errorMessage.ts';
import { CompactionComposer } from './compactionComposer.ts';
import { CompactionReconstructor } from './compactionReconstructor.ts';
import { CompactionStateAudit } from './compactionStateAudit.ts';
import type { CompactionStateAuditResult } from './compactionStateAudit.ts';
import { CompactionStateCodec } from './compactionStateCodec.ts';
import { CompactionTriggerSignals } from './compactionTriggerSignals.ts';
import type { CompactionTriggerSignalsResult } from './compactionTriggerSignals.ts';
import { CompactionToolLedger } from './compactionToolLedger.ts';
import { KernelTexts } from '../util/kernelTexts.ts';

/**
 * 每请求的**固定开销**（不随消息增删变化，但确实占用同一 token 预算）。
 *
 * 存在理由（2026-10-03 清偿 PROJECT_BOARD §3-3 的后半）：压缩阈值此前只拿「消息 content 之和」
 * 与预算比较，而真实请求体还包含两块**恒定占用**——
 *  - **工具 schema**：本轮可见工具的名称 + 描述 + JSON Schema 会随请求发出（默认档 30+ 工具实测
 *    可观；`tool_search` 暴露档也一样在请求体里）；
 *  - **repo-map 尾段**：`StepContextBuilder` 在**压缩之后**才把它追加到消息尾部，于是压缩那一刻
 *    完全看不到它（生产档约 1.5K token）。
 * 两者不入账 ⇒ 记账系统性偏低 ⇒ 长会话**越过真实窗口才触发压缩**，下一步直接把超窗请求发给上游
 * （fail-open 到 400）。把固定开销显式预留进同一预算，判据才与真实请求体同源。
 */
export interface RequestOverhead {
  /** 本轮可见的工具定义（schema 会随请求发出）。 */
  readonly tools?: readonly ToolDefinition[] | undefined;
  /** 组装后追加到请求尾部的固定文本（repo-map 动态段；压缩时尚未拼入）。 */
  readonly trailingText?: string | undefined;
}

/** 上下文压缩选项。 */
export interface CompactionOptions {
  readonly maxTokens: number;
  readonly keepRecent: number;
  /**
   * 模型上下文窗口（token，V2）：提供时压缩阈值 = floor(window × 0.8)，
   * 优先于 maxTokens。
   */
  readonly contextWindowTokens?: number;
  /**
   * 发往模型前施加**确定性无损收缩**（默认 true）。
   * 只裁「确定冗余」（行尾空白 / 3+ 连续空行 / 整段 JSON 缩进），不删字符级事实，
   * 幂等且单调 ⇒ 逐轮输出稳定（不破坏 prompt 前缀缓存）。关闭时逐字节回到旧行为。
   */
  readonly deterministicShrink?: boolean;
  /**
   * token 估算校准器（CTX-02，可选，2026-10-21）：接入后在样本 ≥5 时按
   * `factor = actual/estimated` 修正自动窗口阈值（只影响 `contextWindowTokens` 档，
   * 用户显式 `compactionMaxTokens` 钉死的预算不修正）。缺省 undefined ⇒ 阈值行为不变。
   */
  readonly calibrator?: TokenEstimatorCalibrator | undefined;
  /**
   * 跨重置便签端口（T3.4 注入点，可选，2026-11-01）：压缩即「上下文重置」——折叠段
   * 生成摘要时把 scratchpad 最新一条交接便签并进摘要（fail-soft，无便签零开销），
   * 使「进行到哪/下一步」的工作记忆跨压缩存活。此前便签只有工具入口、没有自动消费点。
   */
  readonly scratchpad?: ScratchpadPort | undefined;
  /**
   * 外溢端口（2026-11-10 信息保全）：上一代摘要超过内联预算时，**全文写入外溢后端**
   * （`spill_read` 可读回），内联只留定位句柄。为什么不截断：摘要里的任务目标/约束/
   * 结论是用户信息，静默裁掉等于让模型永久失忆；外溢让「上下文有界」与「信息不丢」
   * 同时成立。缺省 undefined ⇒ 不做外溢（宁可摘要长，也不丢字）。
   */
  readonly spill?: SpillPort | undefined;
}

/**
 * 预留固定开销后，仍必须留给消息的预算下限（占基准阈值比例）。
 *
 * 为什么需要下限：预留是「工具 schema + repo-map」这类**不可压缩**的占用，若它已超过阈值，
 * `base - reserved` 会 ≤ 0 ⇒ 压缩会把历史丢到只剩一条（比超窗更糟：用户的历史没了）。
 * 故夹到 20%——此时如实承认「预算已被固定开销吃满」，宁可让上游看到一次偏大的请求，
 * 也不静默清空会话。真正的处置是把窗口调大或收窄工具集，不是把账算到历史头上。
 */
const MIN_BUDGET_SHARE = 0.2;

/** 确定性无损收缩度量（仅统计可收缩角色：user / assistant / tool）。 */
export interface ShrinkReport {
  /** 收缩前字节数（UTF-8）。 */
  readonly beforeBytes: number;
  /** 收缩后字节数（UTF-8）。 */
  readonly afterBytes: number;
  /** 节省字节数（≥ 0）。 */
  readonly savedBytes: number;
  /** 收缩后 / 收缩前 ∈ (0,1]，越小越省；无可收缩内容时为 1。 */
  readonly ratio: number;
}

export type { CompactionState } from '../../contracts/ports/context/compactionState.ts';

/**
 * 折叠段的摘要产物（`summarizeFolded` 的返回值，供 `finishCompaction` 拼装结果）。
 */
interface FoldedSummary {
  /** 最终摘要文本（含台账；降级时为占位文本）。 */
  readonly summary: string;
  /** 摘要是否降级（占位 ⇒ 不写游标、不上抛 state）。 */
  readonly degraded: boolean;
  /** U2-1 状态审计结果（降级时不审计）。 */
  readonly stateAudit: CompactionStateAuditResult | undefined;
  /** 写回的压缩游标（降级时为 undefined）。 */
  readonly newState: CompactionState | undefined;
}

/** 上下文压缩结果。 */
export interface CompactionResult {
  readonly messages: readonly ModelMessage[];
  readonly compacted: boolean;
  readonly summary?: string;
  /** V2：本次调用后生效的压缩状态（未压缩为 undefined）。 */
  readonly state?: CompactionState;
  /** 本次发往模型的消息文本的无损收缩度量（关闭收缩时为 undefined）。 */
  readonly shrink?: ShrinkReport;
  /**
   * 摘要是否**降级**（无模型/模型失败/远程摘要失败 ⇒ 拿到了占位摘要）。
   *
   * 降级时仍然返回可用的 messages（本次请求不能炸），但**不会写回 `state`**：
   * 把占位摘要写进游标等于让后续每一步都复用它，一次 429 就会让长会话永久失忆。
   */
  readonly degraded?: boolean;
  /**
   * 压缩后**状态审计**（U2-1，shadow）：四类关键工作状态（已改文件/验证命令/未完成待办/
   * 结构段）是否仍在摘要或台账里。只上报不改变产物；降级占位摘要不审计（占位无信息可核对）。
   */
  readonly stateAudit?: CompactionStateAuditResult;
  /**
   * 触发信号（U2-1，shadow）：预算占比 / 轮数 / 工具结果占比 / 重复率 + 组合规则的参考判定。
   * 仅在真正走到「压或不压」的决策点时给出（游标复用快路径不算）；不改决策，供对照数据消费。
   */
  readonly signals?: CompactionTriggerSignalsResult;
}

/**
 * 判断位置 `idx` 处的 tool 消息有没有前序 assistant.tool_calls 与之匹配。
 * 用于把 compaction 后会被 DeepSeek/OpenAI HTTP 400 拒收的"orphan tool 块"挪进 head。
 */

/** 压缩事件标记前缀（写回事件日志供崩溃恢复解析）。 */
export const COMPACTION_MARKER = 'OMNI_COMPACTION_V1';

/** 上下文压缩器：超预算时把较早历史折叠为摘要，保留最近消息（无模型则退化为截断）。 */
export class ContextCompactor {
  /**
   * 上一代摘要的内联字符上限（2026-11-10 信息保全改造）。
   *
   * 超限不是截断，而是把全文写入 `SpillPort` 并在内联摘要里留 `spill_read` 句柄；
   * 无外溢通道时保留原文（宁可上下文偏大，也不丢用户信息）。
   */
  public static readonly MAX_INLINE_SEED_CHARS = 12_000;

  private readonly estimator = new TokenEstimator();
  /** 确定性无损收缩器（无状态，可安全复用）。 */
  private readonly shrinker = new DeterministicCompressor();
  /** 收缩开关：默认开（选项缺省 undefined 视为开）。 */
  private readonly shrinkEnabled: boolean;
  /**
   * 工具定义 → token 数缓存（按对象引用）。
   *
   * 为什么：固定开销**每步**都要重算（见 {@link RequestOverhead}），而工具定义在会话内是静态的；
   * 不缓存就要每步把 30+ 个 schema 重新 `JSON.stringify`（可测出毫秒级浪费）。
   * 用 WeakMap 而非 Map：注册表热卸载/重载后旧条目可被回收，不构成泄漏。
   */
  private readonly toolTokenCache = new WeakMap<ToolDefinition, number>();

  public constructor(private readonly options: CompactionOptions) {
    this.shrinkEnabled = options.deterministicShrink !== false;
  }

  /**
   * 可收缩角色判定：会话内容（user / assistant / tool）可收缩；system 由 harness 精心编排，不动。
   * @param message 待判定消息。
   * @returns 该消息是否属于可收缩角色。
   */
  private static isShrinkable(message: ModelMessage): boolean {
    return message.role === 'user' || message.role === 'assistant' || message.role === 'tool';
  }

  /**
   * head 里是否有**值得折叠的对话内容**（至少一条非空 user / assistant 消息）。
   *
   * head = [system]（边界落在 1）时拿去调摘要模型，只会得到「任务目标：无（历史为空…）」的
   * 零信息摘要还被当成正式折叠结果（2026-10-07 真机实测）——摘要的前提是**有对话可摘**。
   * @param head 候选折叠段。
   * @returns 存在可折叠对话为 true。
   */
  private static hasFoldableConversation(head: readonly ModelMessage[]): boolean {
    return head.some(
      (m) => (m.role === 'user' || m.role === 'assistant') && m.content.trim() !== '',
    );
  }

  /**
   * 对消息施加**确定性无损收缩**：只改 `content`，不动 toolCalls / reasoningContent /
   * images / files / toolCallId（这些是 wire 层结构与思考模式回传硬要求）。
   * @param messages 待收缩的消息列表。
   * @returns 收缩后的消息与前后字节度量（未开启收缩时原样返回、度量为 undefined）。
   */
  private shrink(messages: readonly ModelMessage[]): {
    readonly messages: readonly ModelMessage[];
    readonly report: ShrinkReport | undefined;
  } {
    if (!this.shrinkEnabled) {
      return { messages, report: undefined };
    }
    let beforeBytes = 0;
    let afterBytes = 0;
    const out = messages.map((message) => {
      if (!ContextCompactor.isShrinkable(message)) {
        return message;
      }
      const before = message.content;
      const after = this.shrinker.shrinkLossless(before);
      if (after === before) {
        // 未变化只计一次字节：两步之间绝大多数消息命中 shrink 缓存，这里再省一次 encode。
        const bytes = this.shrinker.byteLength(before);
        beforeBytes += bytes;
        afterBytes += bytes;
        return message;
      }
      beforeBytes += this.shrinker.byteLength(before);
      afterBytes += this.shrinker.byteLength(after);
      return { ...message, content: after };
    });
    return {
      messages: out,
      report: {
        beforeBytes,
        afterBytes,
        savedBytes: Math.max(0, beforeBytes - afterBytes),
        ratio: beforeBytes === 0 ? 1 : afterBytes / beforeBytes,
      },
    };
  }

  /** 注入原生（Rust 内核）token 估算器：传入后内部估算走原生路径。
   * @returns 无返回值。
   */
  public setNativeEstimator(fn: (messages: readonly TokenAccountableMessage[]) => number): void {
    this.estimator.setNativeEstimator(fn);
  }

  /**
   * 内部估算器的只读访问器（供 `StepRunner` 的容量分解器共享同一实例）。
   *
   * 为什么暴露：`ContextBreakdownEstimator` 缺省自建一套 `TokenEstimator`，与本类的内部
   * 实例构成**两套并行缓存栈**——同一批消息的记账文本与计数被各缓存一份（per-message
   * WeakMap + 512-LRU ×2），长会话白滞留约一份转录体积（RESEARCH-2026-11 实测滞留/转录比
   * 5.1× 的主要可去项）。注入同一实例后两栈合一，原生下沉也只有一个事实源。
   * @returns 本类内部使用的 TokenEstimator（原生下沉经 {@link ContextCompactor.setNativeEstimator}）。
   */
  public estimatorOf(): TokenEstimator {
    return this.estimator;
  }

  /**
   * 生效压缩阈值：给了 contextWindowTokens 则 0.8×window 优先。
   *
   * 若注入了校准器且样本 ≥5，按 `factor = actual/estimated` 修正该**自动档**阈值：
   * 后端实际比本地估得多（factor>1）就提前压缩；估得少（factor<1）就放宽。
   * 用户显式 `compactionMaxTokens`（未传 contextWindowTokens）是钉死的预算，不受校准影响。
   */
  private get threshold(): number {
    if (this.options.contextWindowTokens !== undefined && this.options.contextWindowTokens > 0) {
      const base = Math.floor(this.options.contextWindowTokens * 0.8);
      const ratio = this.options.calibrator?.thresholdRatio() ?? 1;
      return Math.max(100, Math.floor(base * ratio));
    }
    return this.options.maxTokens;
  }

  /**
   * 扣除每请求固定开销后的**可用消息预算**（消息估算值与之比较）。
   *
   * 见 {@link RequestOverhead}：工具 schema 与 repo-map 尾段与消息同处一份请求体，
   * 必须一起进预算，否则记账偏低会导致「越过真实窗口才压缩」。
   * @param overhead 本轮固定开销（缺省即 0，行为与改造前逐字一致）。
   * @returns 可用预算（最低夹在基准阈值的 {@link MIN_BUDGET_SHARE} 比例以上）。
   */
  private effectiveThreshold(overhead?: RequestOverhead): number {
    const base = this.threshold;
    const reserved = this.overheadTokens(overhead);
    if (reserved <= 0) {
      return base;
    }
    const floor = Math.max(1, Math.floor(base * MIN_BUDGET_SHARE));
    return Math.max(floor, base - reserved);
  }

  /**
   * 估算每请求固定开销的 token 数（工具 schema 每条按定义对象缓存 + 尾部文本）。
   * @param overhead 本轮固定开销（可缺省）。
   * @returns 固定开销 token 估算值。
   */
  private overheadTokens(overhead?: RequestOverhead): number {
    if (overhead === undefined) {
      return 0;
    }
    let total = 0;
    for (const tool of overhead.tools ?? []) {
      const cached = this.toolTokenCache.get(tool);
      if (cached !== undefined) {
        total += cached;
        continue;
      }
      const tokens = this.estimator.estimate(
        JSON.stringify({
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        }),
      );
      this.toolTokenCache.set(tool, tokens);
      total += tokens;
    }
    const trailing = overhead.trailingText;
    if (trailing !== undefined && trailing !== '') {
      total += this.estimator.estimate(trailing);
    }
    return total;
  }

  /**
   * 游标快路径：状态存在且前缀指纹匹配 → 复用既有摘要（零 LLM 调用），不匹配则返回 undefined
   * 让调用方走主路径重算（自动失效，绝不复用错误摘要）。
   * @param messages 全量消息。
   * @param state 上一步写回的压缩游标。
   * @param budget 扣除固定开销后的可用消息预算（{@link ContextCompactor.effectiveThreshold}）。
   * @param pinned 必须原样保留的前导 system 段（world_state / 项目指令 / 技能）。
   * @returns 复用成功时的结果；无游标 / 游标越界 / 指纹漂移时为 undefined。
   */
  private tryReuseState(
    messages: readonly ModelMessage[],
    state: CompactionState | undefined,
    budget: number,
    pinned: readonly ModelMessage[],
  ): CompactionResult | undefined {
    if (state === undefined || state.compactedUpTo <= 0 || state.compactedUpTo >= messages.length) {
      return undefined;
    }
    const head = messages.slice(0, state.compactedUpTo);
    if (CompactionStateCodec.headFingerprint(head) !== state.headHash) {
      log.debug('compaction.state.stale', {
        compactedUpTo: state.compactedUpTo,
        messages: messages.length,
      });
      return undefined;
    }
    const tail = this.shrink(
      ToolRoundSanitizer.sanitizeToolRounds(messages.slice(state.compactedUpTo)),
    );
    // 与主路径**共用**预算组装：否则同一输入在「首次压缩」与「复用游标」下给出不同条数
    // （实测：主路径 2 条、快路径 3 条），既不一致又可能超预算。
    const composed = CompactionComposer.compose(
      state.summary,
      tail.messages,
      budget,
      pinned,
      this.estimator,
    );
    if (composed.dropped > 0) {
      // **不能在这里静默丢**（2026-10-21 修）：游标快路径原先会从 tail 头部逐条丢弃，
      // 但既不更新摘要、也不前移游标、也不记日志 ⇒ 长会话第一次压缩后，中段历史
      // 以「滑窗淘汰」方式无痕消失，模型只看到旧摘要 + 最新几条，且事后无法从日志发现。
      //
      // 能重新折叠就交给主路径：真实 boundary 还能前移时，把旧 tail 纳入新 head，
      // 生成覆盖更长的摘要并写回游标。用 roundAlignedBoundary 而不是裸下标，
      // 否则「边界被工具轮对齐左移」会让同一 boundary 反复触发重折叠。
      const foldableUpTo = ContextCompactor.roundAlignedBoundary(
        messages,
        messages.length - Math.max(0, this.options.keepRecent),
      );
      if (state.compactedUpTo < foldableUpTo) {
        log.info('compaction.reuse.overflow', {
          compactedUpTo: state.compactedUpTo,
          foldableUpTo,
          messages: messages.length,
          dropped: composed.dropped,
        });
        return undefined;
      }
      // 预算小到「摘要 + 最近 keepRecent 条」本身就不够：再折叠也不会改善（boundary 不会前移），
      // 只会每步重复调摘要模型。此时如实告警并复用现有摘要，不做无声丢弃。
      log.warn('compaction.reuse.over_budget', {
        compactedUpTo: state.compactedUpTo,
        messages: messages.length,
        dropped: composed.dropped,
        budget,
      });
    }
    return {
      messages: composed.messages,
      compacted: true,
      summary: state.summary,
      state,
      ...(tail.report !== undefined ? { shrink: tail.report } : {}),
    };
  }

  /**
   * 按需压缩（V2）：
   *  - 传 `state` 且前缀指纹匹配 → 直接复用既有摘要（零 LLM 调用），
   *    消灭「每步重复摘要」缺陷（审计 P0-1）。
   *  - 指纹不匹配（前缀漂移，如历史被回滚/编辑）→ 自动失效重算，绝不复用错误摘要。
   *  - 不传 state 时行为与旧版逐字节兼容（无游标，每次重算）。
   *
   * `overhead` 为每请求固定开销（工具 schema / repo-map 尾段）：给了就与消息共用同一预算，
   * 判据才与真实请求体同源（见 {@link RequestOverhead}）。**缺省时行为与改造前逐字一致**。
   * @param messages 待压缩消息（已投影但未追加 repo-map 尾段）。
   * @param state 上一步写回的压缩游标（可缺省）。
   * @param overhead 本轮固定开销（可缺省）。
   * @param force 为 true 时**即使未达阈值也强制折叠**（LR-03：prompt-too-long 反应式压缩）。
   * @returns 压缩结果（含是否真的压缩、摘要、写回游标与收缩度量）。
   */
  public async compact(
    messages: readonly ModelMessage[],
    state?: CompactionState,
    overhead?: RequestOverhead,
    force = false,
    /** 会话 id（外溢上一代摘要用；缺省时不做外溢，信息不丢）。 */
    sessionId?: string,
  ): Promise<CompactionResult> {
    // 图片的视觉 token 无法从 base64 反推（TokenEstimator 只记信封），但它在真实窗口里的占用
    // 是确定的：按保守常数从预算里扣掉，避免「本地算 83k、provider 报 120k」时才发现超窗。
    const budget = Math.max(
      100,
      this.effectiveThreshold(overhead) - ContextCompactor.imageTokensOf(messages),
    );
    // 前导 system 段是**常驻指令**（world_state / AGENTS.md / 技能注入），必须钉在头部：
    // 它是 harness 编排的一部分，不属于「可折叠的历史」。折进摘要后模型只会看到摘要模型
    // 转述的「关键约束」，实测会写成「无」⇒ 压缩后开始不守规矩（2026-10-21 实测）。
    const pinned = CompactionComposer.leadingSystemMessages(messages);
    // 游标快路径：前缀未漂移 → 复用摘要，不调 LLM。强制压缩时跳过（要重新折叠更大范围）。
    if (!force) {
      const reused = this.tryReuseState(messages, state, budget, pinned);
      if (reused !== undefined) {
        return reused;
      }
    }
    const estimated = this.estimator.estimateMessages(messages);
    const signals = ContextCompactor.measureSignals(messages, estimated, budget, force);
    if (!force && estimated <= budget) {
      // 未达压缩阈值：不折叠历史，但仍施加无损收缩（逐轮可复现 ⇒ 不破坏前缀缓存）。
      const shrunk = this.shrink(messages);
      return {
        messages: shrunk.messages,
        compacted: false,
        ...(shrunk.report !== undefined ? { shrink: shrunk.report } : {}),
        signals,
      };
    }
    // 强制压缩时把 tail 压到更小（至少保留 2 条最近消息），否则「摘要 + 大 tail」仍可能超窗。
    log.debug('compaction.triggered', {
      estimated,
      threshold: budget,
      reserved: this.overheadTokens(overhead),
      keepRecent: this.options.keepRecent,
      force,
    });
    const keepCount = force
      ? Math.min(this.options.keepRecent, Math.max(2, messages.length - 1))
      : Math.min(this.options.keepRecent, messages.length);
    const headEnd = ContextCompactor.roundAlignedBoundary(messages, messages.length - keepCount);
    // 切 tail 时边界**必须落在工具轮之外**（2026-10-03 修，轮对齐）：边界算法见
    // `roundAlignedBoundary`——tail 起点落在轮中间会让摘要请求以「有 tool_calls 无响应」
    // 收尾：宽容端点剥掉 tool_calls（摘要看不到那轮调用），严格端点直接 400。
    const tail = this.shrink(ToolRoundSanitizer.sanitizeToolRounds(messages.slice(headEnd)));
    const head = messages.slice(0, headEnd);
    if (head.length === 0 || !ContextCompactor.hasFoldableConversation(head)) {
      return this.compactWithoutHead(messages, head, budget);
    }
    const folded = await this.summarizeFolded(messages, state, head, headEnd, budget, sessionId);
    return this.finishCompaction(folded, tail, pinned, budget, signals);
  }

  /**
   * U2-1 触发信号（shadow）：现行阈值决策 + 组合规则参考判定一并留痕。两者**分歧**升为 info
   * ——那是后续「要不要翻默认」的对照数据落点；一致时 debug，不刷屏。不改任何决策。
   * @param messages 当前请求消息。
   * @param estimated 已算好的消息估算 token。
   * @param budget 生效预算（与决策同口径）。
   * @param force 是否强制压缩（只进日志，便于区分归因）。
   * @returns 信号快照（随 CompactionResult.signals 上抛）。
   */
  private static measureSignals(
    messages: readonly ModelMessage[],
    estimated: number,
    budget: number,
    force: boolean,
  ): CompactionTriggerSignalsResult {
    const signals = CompactionTriggerSignals.measure(messages, estimated, budget);
    const thresholdWouldTrigger = estimated > budget;
    if (signals.combinedWouldTrigger !== thresholdWouldTrigger) {
      log.info('compaction.signals.delta', { ...signals, thresholdWouldTrigger, force });
    } else {
      log.debug('compaction.signals', { ...signals, thresholdWouldTrigger, force });
    }
    return signals;
  }

  /**
   * 对折叠段生成摘要并落状态（F6 增量种子 / 台账 / U2-1 状态审计 / 游标）。
   *
   * **2026-11-03 确定性重建（盘点 BLOCKER 修复）**：摘要不再由模型生成——
   * `CompactionReconstructor` 从折叠段机械摘录「任务目标（user 原文）+ 历史经过」，
   * 工具台账（`CompactionToolLedger`）与交接便签（scratchpad）继续追加。全链路纯函数：
   * 同输入逐字节同输出、零模型调用、**不可能降级**——旧路径里「无模型/模型失败 ⇒ 占位
   * 摘要 + 不写游标」的降级面整体消灭（一次 429 让长会话永久失忆的那类故障不存在了）。
   * @param messages 全部消息（增量种子判定要用游标覆盖前缀）。
   * @param state 上一步写回的压缩游标（可缺省）。
   * @param head 被折叠的消息段。
   * @param headEnd 折叠边界（写进游标）。
   * @param budget 可用消息预算（台账加不加由它定）。
   * @param sessionId 会话 id（外溢上一代摘要用）。
   * @returns 摘要、降级标记（恒 false，保留字段以兼容调用方）、状态审计与写回游标。
   */
  private async summarizeFolded(
    messages: readonly ModelMessage[],
    state: CompactionState | undefined,
    head: readonly ModelMessage[],
    headEnd: number,
    budget: number,
    sessionId: string | undefined,
  ): Promise<FoldedSummary> {
    // F6：游标覆盖的前缀仍完整时，用「已有摘要 + 新增段」做增量重建，而不是把整段
    // head 再摘录一遍。前缀漂移/游标无效时退回全量重建（正确性优先）。
    const { seed, fresh } = this.resolveSummarySeed(messages, state, head, headEnd);
    // 信息保全（2026-11-10）：上一代摘要超内联预算时全文外溢、内联只留句柄；
    // 绝不静默截断用户信息。无外溢通道时原样保留（宁可上下文大一点）。
    const inlineSeed = await this.inlineSeedOf(seed, sessionId);
    // 确定性重建 + 交接便签（T3.4 消费点）：便签并入预算口径，工作记忆跨压缩存活。
    const rawSummary = CompactionReconstructor.rebuild(fresh, inlineSeed);
    const handoff = this.options.scratchpad?.latest();
    const withHandoff =
      handoff !== undefined && handoff.text.trim() !== ''
        ? rawSummary + KernelTexts.get('contextCompactor.withHandoff.text.1') + handoff.text
        : rawSummary;
    // 确定性产物恒可用（非空、非占位）——`degraded` 保留字段恒 false；游标恒写。
    const summary = CompactionToolLedger.append(withHandoff, head, budget);
    // U2-1 状态审计（shadow）：摘要写游标前，确定性核对关键工作状态是否还在（只留痕，不改产物）。
    const stateAudit = CompactionStateAudit.auditAndLog(summary, head);
    const newState: CompactionState = {
      compactedUpTo: headEnd,
      headHash: CompactionStateCodec.headFingerprint(head),
      summary,
    };
    return { summary, degraded: false, stateAudit, newState };
  }

  /**
   * 上一代摘要的内联形态：超预算则全文外溢、返回可读回的句柄文本。
   *
   * 关键纪律：外溢失败/未配置时**返回原文**——内存压力不得以丢用户信息为代价；
   * 摘要长度在此情况下继续增长是已知的、诚实接受的代价。
   * @param seed 上一代摘要（可能已含更早的句柄引用）。
   * @param sessionId 会话 id（外溢分区）。
   * @returns 内联种子文本。
   */
  private async inlineSeedOf(
    seed: string | undefined,
    sessionId: string | undefined,
  ): Promise<string | undefined> {
    if (seed === undefined || seed.length <= ContextCompactor.MAX_INLINE_SEED_CHARS) {
      return seed;
    }
    const spill = this.options.spill;
    if (spill === undefined || sessionId === undefined) return seed;
    try {
      const handle = await spill.spill(seed, sessionId);
      return KernelTexts.get('contextCompactor.seedSpillRef.text.1', {
        arg0: handle.id,
        arg1: String(seed.length),
      });
    } catch (error) {
      log.warn('compaction.seed_spill.failed', {
        sessionId,
        chars: seed.length,
        error: ErrorMessage.of(error),
      });
      return seed;
    }
  }

  /**
   * 组装压缩结果：摘要 + 最近消息落预算（超了丢旧 tail）、写完成日志、拼返回值。
   * @param folded 折叠段摘要产物（见 {@link summarizeFolded}）。
   * @param tail 已收缩的最近消息。
   * @param pinned 前导 system 段（永不折叠）。
   * @param budget 可用消息预算。
   * @param signals 触发信号快照（shadow）。
   * @returns 压缩结果。
   */
  private finishCompaction(
    folded: FoldedSummary,
    tail: { readonly messages: readonly ModelMessage[]; readonly report: ShrinkReport | undefined },
    pinned: readonly ModelMessage[],
    budget: number,
    signals: CompactionTriggerSignalsResult,
  ): CompactionResult {
    // 兜底：摘要 + 最近消息**仍超预算**时，丢弃较旧的 tail 消息（保留摘要与最新一条）。
    // 与游标快路径共用同一方法，保证两条路径结果一致。
    const composed = CompactionComposer.compose(
      folded.summary,
      tail.messages,
      budget,
      pinned,
      this.estimator,
    );
    const final = composed.messages;
    log.info('compaction.done', {
      keepRecent: final.length - 1,
      summaryLen: folded.summary.length,
      shrunkBytes: tail.report?.savedBytes ?? 0,
      extraDroppedMessages: composed.dropped,
    });
    const state =
      folded.newState === undefined
        ? undefined
        : ContextCompactor.withEvidence(folded.newState, folded.stateAudit, signals);
    return {
      messages: final,
      compacted: true,
      summary: folded.summary,
      ...(state !== undefined ? { state } : {}),
      ...(folded.degraded ? { degraded: true } : {}),
      ...(folded.stateAudit !== undefined ? { stateAudit: folded.stateAudit } : {}),
      signals,
      ...(tail.report !== undefined ? { shrink: tail.report } : {}),
    };
  }

  /**
   * 把压缩时的 shadow 证据挂到写回游标上（alpha.21）：状态审计与触发信号随
   * `OMNI_COMPACTION_V1` 事件持久化，上下文面板无需重算即可如实呈现。
   *
   * shadow 语义不变——证据只存不改，压缩产物/时机零变化。审计/信号缺省时原样返回。
   * @param state 新游标
   * @param audit 状态审计结论（可缺省）
   * @param signals 触发信号（可缺省）
   * @returns 带证据的游标（不修改入参）
   */
  private static withEvidence(
    state: CompactionState,
    audit: CompactionStateAuditResult | undefined,
    signals: CompactionTriggerSignalsResult | undefined,
  ): CompactionState {
    return {
      compactedUpTo: state.compactedUpTo,
      headHash: state.headHash,
      summary: state.summary,
      ...(audit !== undefined
        ? {
            audit: {
              ok: audit.ok,
              missing: [...audit.missing],
              checked: { ...audit.checked },
            },
          }
        : {}),
      ...(signals !== undefined
        ? {
            signals: {
              budgetRatio: signals.budgetRatio,
              turns: signals.turns,
              toolResultShare: signals.toolResultShare,
              repetitionRate: signals.repetitionRate,
              combinedWouldTrigger: signals.combinedWouldTrigger,
            },
          }
        : {}),
    };
  }

  /**
   * 没有可折叠 head 时的兜底：不生成摘要，按真实预算丢弃最旧消息。
   *
   * 无 head 可折叠（keepRecent ≥ 总条数），或 head 里**只剩 system 提示、没有任何对话内容**
   * ⇒ 没有摘要可生成，但**绝不能原样透传**：旧实现在这里返回 tail 却报 `compacted: true` +
   * summary '[历史已省略]'，实测「阈值 100、输入 4 万字符 → 输出 4 万字符、out===in」，即
   * **假称已压缩、上下文仍超预算**（fail-open：下一步直接把超窗请求发给端点）。现按真实预算
   * 兜底丢弃最旧消息，并如实报告丢弃条数；若本就在预算内则如实回 `compacted: false`（不谎报）。
   *
   * 「head 只剩 system」这一支是 2026-10-07 用户实测补的：真机会话（新项目 sess_muxj2kcl_1）
   * 首次压缩的边界恰好落在 1，拿**光秃秃的 system 提示**去调摘要模型，模型如实答
   * 「任务目标：无（历史为空…）」——这份零信息摘要随后被写成 OMNI_COMPACTION_V1 游标并
   * 注入后续每一步请求，模型据此认为自己「完全完成不了这样的任务」。没有对话可折叠就
   * 如实走丢弃兜底，**兜底作用在全部消息上**——head 里的 system 提示不能因为"所在段
   * 不可折叠"而被丢出上下文（它本该一直保留）。
   * @param messages 全部消息
   * @param head 边界前的消息（仅用于报告是否只剩 system）
   * @param budget 扣除固定开销后的可用消息预算
   * @returns 预算内的消息 + 真实丢弃条数
   */
  private compactWithoutHead(
    messages: readonly ModelMessage[],
    head: readonly ModelMessage[],
    budget: number,
  ): CompactionResult {
    const all = this.shrink(ToolRoundSanitizer.sanitizeToolRounds(messages));
    const bounded = CompactionComposer.dropOldest(all.messages, budget, this.estimator);
    // R11/L 属性测试反例：head 为空（keepRecent 覆盖全部消息）时，旧实现只丢最旧消息、
    // 只留「最早 N 条已省略」占位——首个用户请求会彻底消失。修复分两步：
    //  1. 前导 system（常驻指令）单独作为 pinned，绝不进摘要、绝不被 tail 丢弃；
    //  2. 对被丢的 **body 前缀**做最小重建（只保首个用户请求的短摘录），再用 compose 组装，
    //     摘要本身有界，避免「保住请求却让整段摘要超预算」。
    const pinned = CompactionComposer.leadingSystemMessages(all.messages);
    const body = all.messages.slice(pinned.length);
    const keptBody = bounded.messages.slice(pinned.length);
    const dropped = body.slice(0, Math.max(0, body.length - keptBody.length));
    const firstUser = dropped.find((message) => message.role === 'user');
    let preserved =
      firstUser !== undefined
        ? CompactionReconstructor.rebuild(
            [{ role: 'user', content: firstUser.content.slice(0, 240) }],
            undefined,
          )
        : undefined;
    let composed =
      preserved !== undefined
        ? CompactionComposer.compose(preserved, keptBody, budget, pinned, this.estimator)
        : undefined;
    // 摘要本身也要服从预算：超预算时确定性折半，直到「摘要 + pinned + 最近消息」装得下。
    let guard = 0;
    while (
      preserved !== undefined &&
      composed !== undefined &&
      this.estimator.estimateMessages(composed.messages) > budget &&
      preserved.length > 40 &&
      guard < 8
    ) {
      preserved = preserved.slice(0, Math.max(40, Math.floor(preserved.length / 2)));
      composed = CompactionComposer.compose(preserved, keptBody, budget, pinned, this.estimator);
      guard += 1;
    }
    const finalMessages = composed !== undefined ? composed.messages : bounded.messages;
    log.info('compaction.done', {
      keepRecent: finalMessages.length - pinned.length,
      droppedMessages: bounded.dropped,
      summaryLen: preserved?.length ?? 0,
      headWithoutConversation: head.length > 0,
    });
    return {
      messages: finalMessages,
      compacted: bounded.dropped > 0,
      ...(preserved !== undefined ? { summary: preserved } : {}),
      ...(all.report !== undefined ? { shrink: all.report } : {}),
    };
  }

  /**
   * 消息里图片附件的**保守 token 估算**（每张 {@link ContextImageBudget.IMAGE_TOKEN_ESTIMATE}）。
   *
   * 为什么不改 `TokenEstimator`：它的记账口径被 Rust 原生实现逐位镜像
   *（`crates/omni-napi/src/handler.rs::accountable_text`），单边改动会让「原生开/关」给出
   * 不同的压缩时机。这里只在**压缩预算**上扣减，不改变对外记账口径。
   *
   * @param messages 待压缩消息。
   * @returns 图片附件对应的 token 估算（无图为 0）。
   */
  private static imageTokensOf(messages: readonly ModelMessage[]): number {
    let count = 0;
    for (const message of messages) {
      count += message.images?.length ?? 0;
      for (const file of message.files ?? []) {
        if (file.mediaType.startsWith('image/')) count += 1;
      }
    }
    return count * ContextImageBudget.IMAGE_TOKEN_ESTIMATE;
  }

  /**
   * 解析二次折叠的摘要种子：游标前缀 hash 仍有效时返回「旧摘要 + 新增段」，否则回退全量 head。
   * @param messages 全部消息。
   * @param state 上一条压缩游标（可能 undefined）。
   * @param head 本次待折叠的完整 head。
   * @param headEnd head 结束下标。
   * @returns 摘要种子（无则 undefined）与实际喂给摘要模型的消息。
   */
  private resolveSummarySeed(
    messages: readonly ModelMessage[],
    state: CompactionState | undefined,
    head: readonly ModelMessage[],
    headEnd: number,
  ): { seed?: string; fresh: readonly ModelMessage[] } {
    if (
      state === undefined ||
      state.compactedUpTo <= 0 ||
      state.compactedUpTo >= headEnd ||
      CompactionStateCodec.headFingerprint(messages.slice(0, state.compactedUpTo)) !== state.headHash
    ) {
      return { fresh: head };
    }
    const fresh = messages.slice(state.compactedUpTo, headEnd);
    log.debug('compaction.resummarize', {
      compactedUpTo: state.compactedUpTo,
      headEnd,
      freshMessages: fresh.length,
    });
    return { seed: state.summary, fresh };
  }

  /**
   * 把候选边界左移到**工具轮之外**：tail 不得从 tool 消息开始（assistant 已进 head），
   * 也不得从 assistant(tool_calls) 开始（其结果必在 tail）——两者都是把一个工具轮切两半。
   * @param messages 全量消息（良构投影：tool 消息的配对 assistant 必在其前）。
   * @param start 初始候选边界（`messages.length - keepCount`，可为负/越界）。
   * @returns 轮对齐后的边界（≥ 0；0 表示无可折叠 head，走丢弃兜底）。
   */
  private static roundAlignedBoundary(messages: readonly ModelMessage[], start: number): number {
    let headEnd = Math.max(0, Math.min(start, messages.length));
    while (headEnd > 0) {
      // 直接下标读取：`ArrayAt.at` 在 headEnd === messages.length（keepRecent=0 的合法配置）
      // 时会抛 RangeError，把「不保留最近消息」变成整个压缩流程失败。这里用越界即 undefined
      // 的普通读取，让下面的守卫真正生效。
      const message = messages[headEnd];
      if (message === undefined) {
        break;
      }
      if (message.role === 'tool') {
        // 左移穿过结果，去认领其 assistant（下一轮迭代命中下方分支）。
        headEnd -= 1;
        continue;
      }
      if (message.role === 'assistant' && (message.toolCalls?.length ?? 0) > 0) {
        // 工具轮整体让给 tail（结果必在该 assistant 之后、全在 tail 侧）。
        headEnd -= 1;
        continue;
      }
      break;
    }
    return headEnd;
  }
}
