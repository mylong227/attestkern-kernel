import type { CompletionGate } from '../../../contracts/ports/runtime/completionGate/completionGate.ts';
import type { LongHorizonProtocol } from "../../context/longHorizonProtocol.ts";

/** 构造依赖。 */
export interface PreCompletionChecklistDeps {
  /** 长时程任务状态（提供 `verifyCommand` 与验证执行）。 */
  readonly protocol: LongHorizonProtocol;
  /** 已有完成闸门（可选）：本类只做「补一道」，不替换既有判定。 */
  readonly inner?: CompletionGate | undefined;
  /** 写时自验证的最近失败读取器（对齐 `SelfVerifyingToolPort.lastFailure`；可缺省）。 */
  readonly lastFailure?: ((sessionId: string) => string | undefined) | undefined;
}
