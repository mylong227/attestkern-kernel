import type { EffectState } from '../../../contracts/ports/runtime/effectJournal/effectState.ts';

/**
 * 单个 effect 的跨恢复歧义（B+ 方案 P2「effect ambiguity 写入语义」）。
 *
 * 复用 EffectJournal 的对账状态作为单一真源，不重写副作用分类：把 `intent+result` 的对账结论
 * 显式映射成「重放是否会产生未知副作用」的判定输入。
 */
export interface EffectAmbiguity {
  readonly effectId: string;
  /** 来自 EffectReconciliation.state（none/completed/retry_safe/unknown）。 */
  readonly state: EffectState;
}
