import { createHash } from 'node:crypto';
import { Jcs } from '../receipts/jcs.ts';
import { EventMerkle } from '../receipts/eventMerkle.ts';
import { ToolOutputTrust, type ContentTrustTier } from './toolOutputTrust.ts';
import { ToolIntentPolicy } from './toolIntentPolicy.ts';
import type { SessionEvent } from '../../contracts/ports/runtime/event.ts';
import type { ToolCall } from '../../contracts/ports/tool/tool.ts';
import type {
  TaintLevel,
  ToolEffectClass,
} from '../../contracts/ports/security/contextTaint.ts';

/**
 * 会话上下文污点（CTA 的数据面状态）。
 *
 * 从事件流派生：工具结果按 `ToolOutputTrust` 的来源分级抬高污点级；一旦摄入外部/记忆/未知
 * 来源即到 `UNTRUSTED_INGESTED`，摄入工作区文件/本机输出至少 `MIXED_TAINT`。污点级**单调不降**；
 * 需要回到 `TRUSTED_ONLY` 必须显式开新 epoch（本类以新实例表示）。
 *
 * 数据面 Merkle 根：对有序的 JCS 化数据块做域分离叶子（`SHA256(0x00 || JCS(chunk))`），
 * 内部节点复用 `EventMerkle.rootOf`（RFC 6962 奇数上提）。
 */
export class ContextTaint {
  private static readonly MAX_CHUNKS = 256;
  private static readonly MAX_CHUNK_CHARS = 4_096;
  private static readonly LEVEL_ORDER: readonly TaintLevel[] = [
    'TRUSTED_ONLY',
    'MIXED_TAINT',
    'UNTRUSTED_INGESTED',
    'QUARANTINED',
  ];

  private levelValue: TaintLevel = 'TRUSTED_ONLY';
  private readonly chunks: string[] = [];
  private readonly systemParts: string[] = [];

  private constructor() {}

  /**
   * 从事件流派生污点状态。
   * @param events 会话事件（按发生序）。
   * @returns 新实例（不复用，避免跨会话泄漏）。
   */
  public static fromEvents(events: readonly SessionEvent[]): ContextTaint {
    return ContextTaint.accumulator().apply(events);
  }

  /**
   * 会话级**增量**折叠器工厂（M120：全史重建 → 只折新事件）。
   *
   * 每工具步全史重建在长回合下线性劣化（实测 8k 事件 ≈3ms/步）；折叠是 append-only 纯函数，
   * 持有游标后每批只折新事件即可逐位等价。事件流收缩（M86 回滚）⇒ 全量重折（保守方向）。
   * 折叠语义**单源**：{@link fromEvents} 与增量路径共用同一 fold 实现。
   * @returns 就绪的累积器（内部污点实例从 TRUSTED_ONLY 起步）。
   */
  public static accumulator(): ContextTaintAccumulator {
    return new ContextTaintAccumulator(new ContextTaint(), () => new ContextTaint());
  }

  /**
   * 摄入一段系统提示内容（事件流 `system` 事件的折叠入口）。
   * @param content 系统提示文本（原样入 systemParts——与折叠语义逐字一致，不过滤）。
   * @returns 无返回值。
   */
  public observeSystem(content: string): void {
    this.systemParts.push(content);
  }

  /** 当前污点级。 */
  public get level(): TaintLevel {
    return this.levelValue;
  }

  /**
   * 摄入一段数据面内容（按来源分级抬高污点级）。
   * @param text 内容（空/纯空白忽略）。
   * @param tier 来源信任级。
   * @returns 无返回值。
   */
  public observe(text: string, tier: ContentTrustTier): void {
    const trimmed = text.trim();
    if (trimmed === '') return;
    this.chunks.push(trimmed.slice(0, ContextTaint.MAX_CHUNK_CHARS));
    while (this.chunks.length > ContextTaint.MAX_CHUNKS) this.chunks.shift();
    if (tier === 'file' || tier === 'local') {
      this.raise('MIXED_TAINT');
      return;
    }
    this.raise('UNTRUSTED_INGESTED');
  }

  /** 数据面 Merkle 根（无数据块时 = `EventMerkle.EMPTY_ROOT`）。 */
  public merkleRoot(): string {
    const leaves = this.chunks.map((chunk) =>
      createHash('sha256')
        .update(Buffer.from([0]))
        .update(Buffer.from(Jcs.serialize(chunk), 'utf8'))
        .digest('hex'),
    );
    return EventMerkle.rootOf(leaves);
  }

  /** 系统提示摘要：`SHA256(JCS(systemParts))`。 */
  public systemPromptDigest(): string {
    return createHash('sha256')
      .update(Jcs.serialize(this.systemParts))
      .digest('hex');
  }

  /**
   * 工具调用的效果类（从意图分类映射）。
   * @param call 工具调用。
   * @returns 效果类；未知意图按 `STATE_MUTATING`（保守）。
   */
  public static effectClassOf(call: ToolCall): ToolEffectClass {
    const intent = ToolIntentPolicy.classify(call);
    if (intent.kind === 'read') return 'READ_ONLY';
    if (
      intent.kind === 'exec' ||
      intent.kind === 'network' ||
      intent.kind === 'delete' ||
      intent.risk === 'high'
    ) {
      return 'PRIVILEGED_ACTUATE';
    }
    return 'STATE_MUTATING';
  }

  /**
   * 该效果类 + 污点级是否需要 step-up 回执。
   * @param effectClass 工具效果类。
   * @param level 污点级。
   * @returns 需要时为 true（`READ_ONLY` 恒不需要）。
   */
  public static needsStepUp(effectClass: ToolEffectClass, level: TaintLevel): boolean {
    return effectClass !== 'READ_ONLY' && level !== 'TRUSTED_ONLY';
  }

  private raise(next: TaintLevel): void {
    const current = ContextTaint.LEVEL_ORDER.indexOf(this.levelValue);
    const incoming = ContextTaint.LEVEL_ORDER.indexOf(next);
    if (incoming > current) this.levelValue = next;
  }
}

/**
 * 会话级污点增量累积器（M120）。
 *
 * 折叠语义与 {@link ContextTaint.fromEvents} **同一实现**（fromEvents = 新累积器全量路径）：
 * `tool_call` 记名 → `system` 入 systemParts → `tool_result` 按 `ToolOutputTrust` 分级 observe。
 * 持有游标后每批只折新事件；事件流收缩（M86 回滚写墓碑 + 截断重放）⇒ 全量重折——
 * 保守方向，结果与全史重建恒等。
 */
export class ContextTaintAccumulator {
  /** callId → 工具名（结果侧分级查这个名字；跨批次累积）。 */
  private readonly names = new Map<string, string>();
  /** 当前污点状态（收缩重置时整体换新）。 */
  private taint: ContextTaint;
  /** 已折事件数（= 下一批的起始下标）。 */
  private cursor = 0;

  /**
   * @param initial 初始污点实例（由 {@link ContextTaint.accumulator} 私有构造注入——
   *   污点类构造器私有，外部拿不到裸实例，本类是唯一消费方）。
   * @param fresh 收缩重置用的污点工厂（同上）。
   */
  public constructor(
    initial: ContextTaint,
    private readonly fresh: () => ContextTaint,
  ) {
    this.taint = initial;
  }

  /**
   * 折叠事件流的新增尾部（幂等于游标：重复喂同一前缀零成本）。
   * @param events 会话事件（按发生序，恒为全量流）。
   * @returns 当前污点状态（内部实例——调用方只读消费，勿跨会话复用）。
   */
  public apply(events: readonly SessionEvent[]): ContextTaint {
    if (events.length < this.cursor) {
      this.taint = this.fresh();
      this.names.clear();
      this.cursor = 0;
    }
    for (; this.cursor < events.length; this.cursor += 1) {
      const event = events[this.cursor];
      if (event === undefined) continue;
      if (event.type === 'tool_call') {
        const payload = event.payload as { callId?: unknown; name?: unknown } | undefined;
        if (typeof payload?.callId === 'string' && typeof payload?.name === 'string') {
          this.names.set(payload.callId, payload.name);
        }
        continue;
      }
      if (event.type === 'system') {
        const payload = event.payload as { content?: unknown } | undefined;
        if (typeof payload?.content === 'string') this.taint.observeSystem(payload.content);
        continue;
      }
      if (event.type !== 'tool_result') continue;
      const payload = event.payload as {
        callId?: unknown;
        ok?: unknown;
        output?: unknown;
      } | undefined;
      if (payload?.ok !== true || typeof payload?.output !== 'string') continue;
      const name = typeof payload?.callId === 'string' ? this.names.get(payload.callId) : undefined;
      if (name === undefined) continue;
      this.taint.observe(payload.output, ToolOutputTrust.fromToolName(name));
    }
    return this.taint;
  }
}

export type { ContentTrustTier } from './toolOutputTrust.ts';
