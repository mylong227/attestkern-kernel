import type { LoopViolationKind } from "./loopViolationKind.ts";

/** 检测决策：放行 / 注入纠偏 / 熔断。 */
export type LoopDecision =
  | { readonly kind: 'allow' }
  | { readonly kind: 'nudge'; readonly violation: LoopViolationKind; readonly message: string }
  | { readonly kind: 'abort'; readonly violation: LoopViolationKind; readonly message: string };
