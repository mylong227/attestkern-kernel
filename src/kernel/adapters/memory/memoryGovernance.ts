import { createHash } from 'node:crypto';
import type { MemoryFact, MemoryProvenance } from '../../../contracts/ports/memory/longTermMemory/memoryFact.ts';
import { PromptInjectionGuard } from '../../security/promptInjectionGuard.ts';
import type { MemoryAdmission } from "./memoryGovernance/memoryAdmission.ts";
export type { MemoryAdmission } from "./memoryGovernance/memoryAdmission.ts";
export type { MemoryProvenanceInput } from "./memoryGovernance/memoryProvenanceInput.ts";

import type { MemoryProvenanceInput } from "./memoryGovernance/memoryProvenanceInput.ts";

/**
 * 记忆治理（纯逻辑）：来源证据、写入准入、墓碑补丁。
 *
 * 不自动改写 `remember()` 的行为（库级零行为变更）；宿主/蒸馏器可显式调用。
 * 准入是保守下限：空文本/非法重要度/重复内容/注入片段四类拒绝，不做语义事实校验。
 */
export class MemoryGovernance {
  /* v8 ignore next 2 */
  // 纯静态类：私有构造器，实例化路径刻意不可达。
  private constructor() {}

  /**
   * 事实文本内容哈希（trim 后 SHA-256）。
   * @param text 事实文本。
   * @returns 小写十六进制哈希。
   */
  public static contentHash(text: string): string {
    return createHash('sha256').update(text.trim(), 'utf8').digest('hex');
  }

  /**
   * 构造来源证据。
   * @param input 文本 / 来源事件 / 信任档。
   * @returns 不可变 provenance。
   */
  public static provenanceOf(input: MemoryProvenanceInput): MemoryProvenance {
    return {
      sourceEventIds: [...input.sourceEventIds],
      contentHash: MemoryGovernance.contentHash(input.text),
      sourceTrust: input.sourceTrust,
    };
  }

  /**
   * 写入准入。
   * @param fact 待写入事实。
   * @param existing 既有事实（用于内容去重；墓碑事实不参与去重）。
   * @returns 结论；拒绝时带机器可读 reason。
   */
  public static admit(
    fact: MemoryFact,
    existing: readonly MemoryFact[],
  ): MemoryAdmission {
    if (fact.text.trim() === '') return { ok: false, reason: 'empty' };
    if (!Number.isFinite(fact.importance) || fact.importance < 1 || fact.importance > 5) {
      return { ok: false, reason: 'importance' };
    }
    const hash =
      fact.provenance?.contentHash ?? MemoryGovernance.contentHash(fact.text);
    if (
      existing.some(
        (candidate) =>
          candidate.tombstonedAt === undefined &&
          (candidate.provenance?.contentHash ??
            MemoryGovernance.contentHash(candidate.text)) === hash,
      )
    ) {
      return { ok: false, reason: 'duplicate' };
    }
    const scan = PromptInjectionGuard.scanForInjection(fact.text, 'memory');
    if (scan.blocked) return { ok: false, reason: 'injection' };
    return { ok: true };
  }

  /**
   * 墓碑补丁（recall 不再召回，事实保留供审计）。
   * @param reason 墓碑原因。
   * @param now 时钟。
   * @returns `MemoryFactPatch` 兼容对象。
   */
  public static tombstonePatch(
    reason: string,
    now: Date = new Date(),
  ): { readonly tombstonedAt: string; readonly tombstoneReason: string } {
    return { tombstonedAt: now.toISOString(), tombstoneReason: reason };
  }
}
