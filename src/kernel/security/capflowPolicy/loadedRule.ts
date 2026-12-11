import type { CapFlowAction } from '../../../contracts/ports/security/capflow/capFlowAction.ts';
import type { SourceCapability } from '../../../contracts/ports/security/capflow/sourceCapability.ts';

/** 单条策略的运行期形状（校验后收窄）。 */
export interface LoadedRule {
  readonly source: SourceCapability;
  readonly sinks: readonly string[];
  readonly action: CapFlowAction;
}
