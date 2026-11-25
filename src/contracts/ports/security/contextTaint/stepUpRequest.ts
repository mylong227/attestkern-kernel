import type { TaintLevel } from "../contextTaint.ts";
import type { ToolEffectClass } from "./toolEffectClass.ts";

/** step-up 请求（由 CTA 在执行前发起；宿主接审批/策略引擎）。 */
export interface StepUpRequest {
  readonly decisionId: string;
  readonly toolName: string;
  readonly requestDigest: string;
  readonly taintLevel: TaintLevel;
  readonly effectClass: ToolEffectClass;
}
