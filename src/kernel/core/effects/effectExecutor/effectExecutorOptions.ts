import type { SandboxPort } from '../../../../contracts/ports/runtime/sandbox/sandboxPort.ts';
import type { EffectDecisionRecord } from "./effectDecisionRecord.ts";

/** 构造选项。 */
export interface EffectExecutorOptions {
  /** 沙箱端口；缺省 undefined = 不额外裁决（与历史行为一致）。 */
  readonly sandbox?: SandboxPort | undefined;
  /** 裁决审计回调（可选；缺省写 logger）。 */
  readonly onDecision?: ((record: EffectDecisionRecord) => void) | undefined;
}
