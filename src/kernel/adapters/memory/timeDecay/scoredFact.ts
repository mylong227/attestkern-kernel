import type { MemoryFact } from '../../../../contracts/ports/memory/longTermMemory/memoryFact.ts';

/** 带原始相关性分值的记忆事实（时间衰减前）。 */
export interface ScoredFact {
  /** 记忆事实。 */
  readonly fact: MemoryFact;
  /** 相关性分值（BM25 / 共振度等，未经时间衰减）。 */
  readonly score: number;
}
