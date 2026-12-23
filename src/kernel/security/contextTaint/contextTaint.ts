import { createHash } from "node:crypto";
import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import type { TaintLevel } from '../../../contracts/ports/security/contextTaint/taintLevel.ts';
import type { ToolEffectClass } from '../../../contracts/ports/security/contextTaint/toolEffectClass.ts';
import type { ToolCall } from '../../../contracts/ports/tool/tool/toolCall.ts';
import { MerkleTree } from '../../../foundation/merkleTree.ts';
import { Jcs } from "../../../foundation/jcs.ts";
import { ToolIntentPolicy } from "../toolIntentPolicy.ts";
import { type ContentTrustTier } from "../../util/toolOutputTrust.ts";
import { ContextTaintAccumulator } from "./contextTaintAccumulator.ts";

export class ContextTaint {
  private static readonly MAX_CHUNKS = 256;
  private static readonly MAX_CHUNK_CHARS = 4_096;
  /** 叶子域分离字节（与 `EventMerkle` 的 0x00 叶子 / 0x01 内部节点同风格）。 */
  private static readonly LEAF_DOMAIN = 0x00;
  /** 累计链摘要域分离字节（每段入窗时把「历史摘要 + 本段叶子」折一次）。 */
  private static readonly CHAIN_DOMAIN = 0x02;
  /** 承诺叶子域分离字节（把段数/截断标志/累计摘要绑进同一个 Merkle 根）。 */
  private static readonly COMMITMENT_DOMAIN = 0x03;
  private static readonly LEVEL_ORDER: readonly TaintLevel[] = [
    'TRUSTED_ONLY',
    'MIXED_TAINT',
    'UNTRUSTED_INGESTED',
    'QUARANTINED',
  ];

  private levelValue: TaintLevel = 'TRUSTED_ONLY';
  private readonly chunks: string[] = [];
  private readonly systemParts: string[] = [];
  /**
   * 累计链摘要（单调，窗口淘汰不影响它）。
   *
   * R4/p06-5：只有「最后 256 段」的 Merkle 根时，两次完全不同的上下文只要尾部窗口相同就是
   * 同一个根（不需要哈希碰撞）。逐段折链后，任何一段内容/顺序/段数差异都会改变承诺，
   * 且内存恒定 32 字节。
   */
  private chainDigest: string = MerkleTree.EMPTY_ROOT;
  /** 已摄入段数（含已被窗口淘汰的；单调递增）。 */
  private observedChunks = 0;
  /** 是否发生过内容截断或窗口淘汰（= 根不覆盖全部原始内容的如实标志）。 */
  private truncated = false;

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
  public static accumulator(): ContextTaintAccumulator<ContextTaint> {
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
   *
   * 段内容超过单段上限即截断、窗口满即淘汰最旧段——两者都会置 `dataPlaneTruncated`，
   * 并由累计链摘要把**全部**段（含已淘汰）绑进 `merkleRoot()`（R4/p06-5）。
   * @param text 内容（空/纯空白忽略）。
   * @param tier 来源信任级。
   * @returns 无返回值。
   */
  public observe(text: string, tier: ContentTrustTier): void {
    const trimmed = text.trim();
    if (trimmed === '') return;
    const body = trimmed.slice(0, ContextTaint.MAX_CHUNK_CHARS);
    if (body.length < trimmed.length) this.truncated = true;
    const leaf = ContextTaint.leafOf(body);
    this.chainDigest = ContextTaint.linkOf(this.chainDigest, leaf, this.observedChunks);
    this.observedChunks += 1;
    this.chunks.push(body);
    while (this.chunks.length > ContextTaint.MAX_CHUNKS) {
      this.chunks.shift();
      this.truncated = true;
    }
    if (tier === 'file' || tier === 'local') {
      this.raise('MIXED_TAINT');
      return;
    }
    this.raise('UNTRUSTED_INGESTED');
  }

  /**
   * 已摄入段数（含已被窗口淘汰的段）。
   *
   * 进签名信封/审计记录，使「根相同」不再可能来自不同长度的数据面。
   * @returns 非负整数（单调递增）。
   */
  public get dataPlaneChunkCount(): number {
    return this.observedChunks;
  }

  /**
   * 数据面是否发生过截断（单段超限或窗口淘汰）。
   *
   * 进签名信封/审计记录：让「根只承诺了前 4096 字符 / 最后 256 段」这件事可观测，
   * 而不是静默的完整性缺口。
   * @returns 发生过截断/淘汰时为 true。
   */
  public get dataPlaneTruncated(): boolean {
    return this.truncated;
  }

  /**
   * 数据面 Merkle 根。
   *
   * 叶子 = 窗口内各段（与旧口径一致）**外加**一枚承诺叶子：段数 + 截断标志 + 累计链摘要。
   * 因此「不同数据面」不可能得到同一根（窗口滑动不再造成碰撞），且离线复核者可据
   * 信封里的 `dataPlaneChunkCount` / `dataPlaneTruncated` 判断根的覆盖范围。
   * @returns 64 位十六进制根（无数据段时也不等于空根，因为有承诺叶子）。
   */
  public merkleRoot(): string {
    const leaves = this.chunks.map((chunk) => ContextTaint.leafOf(chunk));
    leaves.push(ContextTaint.commitmentLeafOf(this.chainDigest, this.observedChunks, this.truncated));
    return MerkleTree.rootOf(leaves);
  }

  /** 单段叶子：`SHA256(0x00 ‖ JCS(text))`（域分离，避免把内部节点当叶子重放）。 */
  private static leafOf(chunk: string): string {
    return createHash('sha256')
      .update(Buffer.from([ContextTaint.LEAF_DOMAIN]))
      .update(Buffer.from(Jcs.serialize(chunk), 'utf8'))
      .digest('hex');
  }

  /** 累计链：`SHA256(0x02 ‖ 前序摘要 ‖ 本段叶子 ‖ 段序号)`（序号参与 ⇒ 顺序/重复都改变承诺）。 */
  private static linkOf(previousHex: string, leafHex: string, index: number): string {
    return createHash('sha256')
      .update(Buffer.from([ContextTaint.CHAIN_DOMAIN]))
      .update(Buffer.from(previousHex, 'hex'))
      .update(Buffer.from(leafHex, 'hex'))
      .update(Buffer.from(String(index), 'utf8'))
      .digest('hex');
  }

  /** 承诺叶子：`SHA256(0x03 ‖ 累计链摘要 ‖ 段数:截断位)`。 */
  private static commitmentLeafOf(chainDigest: string, chunkCount: number, truncated: boolean): string {
    return createHash('sha256')
      .update(Buffer.from([ContextTaint.COMMITMENT_DOMAIN]))
      .update(Buffer.from(chainDigest, 'hex'))
      .update(Buffer.from(`${String(chunkCount)}:${truncated ? '1' : '0'}`, 'utf8'))
      .digest('hex');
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
