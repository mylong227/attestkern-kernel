import type { SessionRecorder } from '../sessionRecorder.ts';
import type { CancellationToken } from '../loop/cancellationToken.ts';
import type { EventPersister } from '../loop/eventPersister.ts';
import type { AuthorizationLedgerPort } from '../../../contracts/ports/receipts/authorizationLedgerPort.ts';
import type { EffectJournal } from '../effectJournal.ts';
import type { ReasoningEffort } from '../../util/reasoningBudget.ts';
import type { SessionScopedState } from '../session/sessionScopedState.ts';

/** 回合输入（`AgentStepAssembler.assemble` 与 `buildStepRunner` 共用；只列装配需要的字段）。 */
export interface TurnInput {
  readonly recorder: SessionRecorder;
  readonly cancel: CancellationToken;
  readonly persister: EventPersister;
  readonly reasoningEffort: ReasoningEffort | undefined;
  readonly policySnapshotHash: string;
  readonly effectJournal: EffectJournal | undefined;
  readonly authorizationLedger: AuthorizationLedgerPort | undefined;
  /** 会话级跨回合状态（缺省自建；直接构造装配的测试形态零行为变更）。 */
  readonly sessionState?: SessionScopedState | undefined;
}
