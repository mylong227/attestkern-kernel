import type { SandboxDenialCategory } from '../../../../contracts/ports/runtime/sandbox/sandboxDenialCategory.ts';
import type { EffectRequest } from "./effectRequest.ts";

/** 裁决审计记录。 */
export interface EffectDecisionRecord extends EffectRequest {
  /** 是否放行。 */
  readonly allowed: boolean;
  /** 拒绝原因（allowed=false 时）。 */
  readonly reason?: string | undefined;
  /** 拒绝分类（allowed=false 时）。 */
  readonly category?: SandboxDenialCategory | undefined;
}
