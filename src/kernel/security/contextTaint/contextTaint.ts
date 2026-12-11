import { createHash } from "node:crypto";
import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import type { TaintLevel } from '../../../contracts/ports/security/contextTaint/taintLevel.ts';
import type { ToolEffectClass } from '../../../contracts/ports/security/contextTaint/toolEffectClass.ts';
import type { ToolCall } from '../../../contracts/ports/tool/tool/toolCall.ts';
import { EventMerkle } from "../../receipts/eventMerkle.ts";
import { Jcs } from "../../receipts/jcs.ts";
import { ToolIntentPolicy } from "../toolIntentPolicy.ts";
import { type ContentTrustTier } from "../toolOutputTrust.ts";
import { ContextTaintAccumulator } from "./contextTaintAccumulator.ts";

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
