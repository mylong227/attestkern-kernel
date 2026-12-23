import type { SessionRecorder } from '../sessionRecorder.ts';
import type { EventPersister } from '../loop/eventPersister.ts';
import type { AuthorizationLedgerPort } from '../../../contracts/ports/receipts/authorizationLedgerPort.ts';
import type { EffectJournalPort } from '../../../contracts/ports/runtime/effectJournal/effectJournalPort.ts';
import type { ReasoningEffort } from '../../../contracts/ports/model/reasoningEffort.ts';
import type { SessionScopedState } from '../session/sessionScopedState.ts';

/** 回合输入（`AgentStepAssembler.assemble` 与 `buildStepRunner` 共用；只列装配需要的字段）。 */
export interface TurnInput {
  readonly recorder: SessionRecorder;
  readonly signal: AbortSignal;
  readonly persister: EventPersister;
  readonly reasoningEffort: ReasoningEffort | undefined;
  readonly policySnapshotHash: string;
  readonly effectJournal: EffectJournalPort | undefined;
  readonly authorizationLedger: AuthorizationLedgerPort | undefined;
  /** 会话级跨回合状态（缺省自建；直接构造装配的测试形态零行为变更）。 */
  readonly sessionState?: SessionScopedState | undefined;
}
