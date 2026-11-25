import type { EffectIntent } from "./effectIntent.ts";
import type { EffectResult } from "./effectResult.ts";

/** 一行效果日志。 */
export type EffectEntry =
  | ({ readonly kind: 'intent' } & EffectIntent)
  | ({ readonly kind: 'result' } & EffectResult);
