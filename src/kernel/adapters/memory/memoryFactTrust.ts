import type { MemoryFact } from '../../../contracts/ports/memory/longTermMemory/memoryFact.ts';

/**
 * 长期记忆的来源档 / 执行档归一（2026-12-12 CR5 从 `FileLongTermMemory` 拆出）。
 *
 * 单一真源：`provenance.sourceTrust` 优先；缺省按旧口径从 `trust`/`source` 归一。
 * tool 来源（含 `remember` 工具写入）与显式 untrusted 一律 `untrusted`，其余保持原标注。
 * 拆类理由：两档不一致是本轮修的缺陷（工具写入被标可信、回灌时绕过 trustedOnly）；
 * 归一逻辑必须只有一份，且原类已到方法数上限。
 */
export class MemoryFactTrust {
  private constructor() {}

  /**
   * 统一来源档与执行档（幂等）。
   * @param fact 事实。
   * @returns 两档一致的事实；本来一致时返回同一对象。
   */
  public static unify(fact: MemoryFact): MemoryFact {
    const sourceTrust = fact.provenance?.sourceTrust ?? MemoryFactTrust.sourceTrustOf(fact);
    const trust = MemoryFactTrust.trustOf(sourceTrust, fact.trust);
    return trust === fact.trust ? fact : { ...fact, trust };
  }

  /**
   * 来源档：已有 provenance 时用它的 `sourceTrust`（由调用方优先读取）；否则按旧口径归一。
   * @param fact 事实。
   * @returns 来源档。
   */
  public static sourceTrustOf(fact: MemoryFact): 'tool' | 'consolidated' {
    return fact.trust === 'untrusted' || fact.source === 'tool' ? 'tool' : 'consolidated';
  }

  /**
   * 执行档与来源档对齐。
   * @param sourceTrust 来源档。
   * @param existing 事实原有 trust 标注。
   * @returns 执行档。
   */
  public static trustOf(
    sourceTrust: 'user' | 'tool' | 'consolidated',
    existing: MemoryFact['trust'],
  ): MemoryFact['trust'] {
    if (existing === 'untrusted' || sourceTrust === 'tool') return 'untrusted';
    return existing;
  }
}
