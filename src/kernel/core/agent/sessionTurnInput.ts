import type { TurnInput } from '../agentStepAssembler/turnInput.ts';
import type { AppendOnlyEventLog } from '../appendOnlyEventLog.ts';

/** 开场时确定的回合输入。取消信号和持久化器在会话登记成功后绑定。 */
export interface SessionTurnInput {
  readonly sessionId: string;
  readonly eventLog: AppendOnlyEventLog;
  readonly turn: Pick<TurnInput, 'recorder' | 'reasoningEffort' | 'policySnapshotHash' | 'effectJournal' | 'authorizationLedger'>;
}
