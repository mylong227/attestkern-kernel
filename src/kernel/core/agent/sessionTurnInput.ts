import type { AuthorizationLedgerPort } from "../../../contracts/ports/receipts/authorizationLedgerPort.ts";
import type { ReasoningEffort } from "../../util/reasoningBudget.ts";
import { AppendOnlyEventLog } from "../appendOnlyEventLog.ts";
import { EffectJournal } from "../effectJournal.ts";
import { SessionRecorder } from "../sessionRecorder.ts";

/** 回合主体执行的输入（把 continueSession 的局部依赖收敛成对象，避免长参数表）。 */
export interface SessionTurnInput {
  readonly sessionId: string;
  readonly recorder: SessionRecorder;
  readonly eventLog: AppendOnlyEventLog;
  readonly effort: ReasoningEffort | undefined;
  readonly policySnapshotHash: string;
  readonly effectJournal?: EffectJournal | undefined;
  readonly authorizationLedger?: AuthorizationLedgerPort | undefined;
}
