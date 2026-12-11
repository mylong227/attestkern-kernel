import type { AatActionType } from './aatActionType.ts';
import type { AatOutcome } from "./aatOutcome.ts";
import type { AatRecordPhase } from "./aatRecordPhase.ts";
import type { AatSignature } from "./aatSignature.ts";
import type { AatTrustLevel } from "./aatTrustLevel.ts";

/** 一条 AAT 审计记录。 */
export interface AatRecord {
  readonly recordId: string;
  readonly timestamp: string;
  readonly agentId: string;
  readonly agentVersion: string;
  readonly sessionId: string;
  readonly actionType: AatActionType;
  readonly actionDetail: Readonly<Record<string, unknown>>;
  readonly outcome: AatOutcome;
  readonly trustLevel: AatTrustLevel;
  readonly parentRecordId: string | null;
  readonly prevHash: string | null;
  /** 授权主体（AAT -07 起至少应记录；缺失时复核器如实报 `principal_missing`）。 */
  readonly principal?: string | undefined;
  /** 会话内序号（存在则必须从 0 起、逐条 +1）。 */
  readonly sequenceNumber?: number | undefined;
  /** 记录相位；`decision` 的 denied/escalated 必须是 pre_execution。 */
  readonly recordPhase?: AatRecordPhase | undefined;
  /** 指向授权决策记录（动作记录与决策绑定）。 */
  readonly authorizationRecordId?: string | undefined;
  readonly signature?: AatSignature | undefined;
}
