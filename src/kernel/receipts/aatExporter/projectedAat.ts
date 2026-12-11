import type { AatActionType } from '../../../contracts/ports/receipts/aat/aatActionType.ts';
import type { AatOutcome } from '../../../contracts/ports/receipts/aat/aatOutcome.ts';
import type { AatRecordPhase } from '../../../contracts/ports/receipts/aat/aatRecordPhase.ts';

/** 单条事件的 AAT 投影（尚未分配 recordId / 链字段）。 */
export interface ProjectedAat {
  readonly timestamp: string;
  readonly actionType: AatActionType;
  readonly actionDetail: Readonly<Record<string, unknown>>;
  readonly outcome: AatOutcome;
  readonly recordPhase: AatRecordPhase;
  readonly principal?: string | undefined;
  /** 决策记录对应的 toolCallId（用于把后续 tool_call 绑定到决策 recordId）。 */
  readonly decisionCallId?: string | undefined;
  /** tool_call 对应的 toolCallId（用于反查决策 recordId）。 */
  readonly authorizationCallId?: string | undefined;
}
