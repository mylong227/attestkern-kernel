import { MemoryFactTrust } from './memoryFactTrust.ts';
import { createHash } from 'node:crypto';
import type { MemoryFact, MemoryProvenance } from '../../../contracts/ports/memory/longTermMemory/memoryFact.ts';
import type { LongTermMemoryPort } from '../../../contracts/ports/memory/longTermMemory/longTermMemoryPort.ts';
import { AttestError, ErrorCode } from '../../../contracts/errors/attestError.ts';
import { PromptInjectionGuard } from '../../util/api/inputSafety.ts';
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

  /** 时间不可解析时比较为 false；缺省时间沿用 createdAt，认知时间缺省沿用有效时点。 */
  public static isVisibleAt(fact: MemoryFact, asOfMs: number, knowledgeMs: number = asOfMs): boolean {
    return Date.parse(fact.validAt ?? fact.createdAt) <= asOfMs && Date.parse(fact.recordedAt ?? fact.createdAt) <= knowledgeMs;
  }

  /** 执行档和来源档对齐后再补齐缺失的来源证据。 */
  public static governed(fact: MemoryFact): MemoryFact {
    const unified = MemoryFactTrust.unify(fact);
    if (unified.provenance !== undefined) return unified;
    return {
      ...unified,
      provenance: MemoryGovernance.provenanceOf({
        text: unified.text,
        sourceEventIds: [],
        sourceTrust: MemoryFactTrust.sourceTrustOf(unified),
      }),
    };
  }

  public static scope(value: string | undefined, source: 'config' | 'input' = 'input'): string | undefined {
    if (value === undefined) return undefined;
    const scope = typeof value === 'string' ? value.trim() : '';
    if (scope) return scope;
    if (source === 'config') throw new AttestError(ErrorCode.CONFIG_ERROR, 'longTermMemoryScope 不能为空');
    throw new AttestError(ErrorCode.INVALID_ARGUMENT, '记忆作用域不能为空');
  }

  /** 旧端口可能忽略新增的 scope 参数，读取结果必须再次限定。 */
  public static scoped(facts: readonly MemoryFact[], scope?: string): readonly MemoryFact[] {
    return scope === undefined ? facts : facts.filter((fact) => fact.scopeId === scope);
  }

  public static replacementTime(fact: MemoryFact): string {
    return fact.validAt && Date.parse(fact.validAt) > Date.parse(fact.createdAt) ? fact.validAt : fact.createdAt;
  }

  public static commit(store: LongTermMemoryPort, fact: MemoryFact, supersede: readonly string[]): 'stored' | 'evicted' | 'volatile' {
    if (store.commitFact) return store.commitFact(fact, supersede);
    if (fact.scopeId !== undefined && supersede.length) {
      throw new AttestError(ErrorCode.NOT_SUPPORTED, '长期记忆端口不支持按作用域更正');
    }
    store.remember(fact);
    for (const id of supersede) store.update(id, { expiresAt: MemoryGovernance.replacementTime(fact) });
    return 'stored';
  }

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
          (candidate.expiresAt === undefined || Date.parse(candidate.expiresAt) > Date.parse(fact.createdAt)) &&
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
