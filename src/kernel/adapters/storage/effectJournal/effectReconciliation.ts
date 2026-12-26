import type { EffectIntent } from "./effectIntent.ts";
import type { EffectResult } from "./effectResult.ts";
import type { EffectState } from '../../../../contracts/ports/runtime/effectJournal/effectState.ts';

/** 对账结果。 */
export interface EffectReconciliation {
  readonly state: EffectState;
  readonly intent?: EffectIntent | undefined;
  readonly result?: EffectResult | undefined;
}
