import type { CapFlowAction, SourceCapability } from "../../../contracts/ports/security/capflow.ts";

/** 单条策略的运行期形状（校验后收窄）。 */
export interface LoadedRule {
  readonly source: SourceCapability;
  readonly sinks: readonly string[];
  readonly action: CapFlowAction;
}
