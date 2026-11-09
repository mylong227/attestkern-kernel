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
    const taint = new ContextTaint();
    const names = new Map<string, string>();
    for (const event of events) {
      if (event.type === 'tool_call') {
        const payload = event.payload as { callId?: unknown; name?: unknown };
        if (typeof payload.callId === 'string' && typeof payload.name === 'string') {
          names.set(payload.callId, payload.name);
        }
        continue;
      }
      if (event.type === 'system') {
        const payload = event.payload as { content?: unknown };
        if (typeof payload.content === 'string') taint.systemParts.push(payload.content);
        continue;
      }
      if (event.type !== 'tool_result') continue;
      const payload = event.payload as {
        callId?: unknown;
        ok?: unknown;
        output?: unknown;
      };
      if (payload.ok !== true || typeof payload.output !== 'string') continue;
      const name = typeof payload.callId === 'string' ? names.get(payload.callId) : undefined;
      if (name === undefined) continue;
      taint.observe(payload.output, ToolOutputTrust.fromToolName(name));
    }
    return taint;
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

export type { ContentTrustTier } from './toolOutputTrust.ts';
