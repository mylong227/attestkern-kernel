import type { HostLogger } from '../../../contracts/ports/host/hostLogger.ts';
import type { HostIds } from '../../../contracts/ports/host/hostIds.ts';
import type { AgentResult } from '../../../contracts/ports/runtime/agent/agentResult.ts';
import type { CheckpointManagerPort } from '../../../contracts/ports/runtime/checkpointManager/checkpointManagerPort.ts';
import type { EffectJournalPort } from '../../../contracts/ports/runtime/effectJournal/effectJournalPort.ts';
import type { AgentStepAssemblerDeps } from '../agentStepAssembler/agentStepAssemblerDeps.ts';
import type { LongHorizonPort } from '../agentStepAssembler/longHorizonPort.ts';
import type { TurnInput } from '../agentStepAssembler/turnInput.ts';
import type { SessionRecorder } from '../sessionRecorder.ts';
import type { AppendOnlyEventLog } from '../appendOnlyEventLog.ts';
import type { TurnRunner } from '../turnRunner.ts';

/** 每个 Agent 独有的会话装配。所有依赖在公开构造入口绑定。 */
export interface AgentBindings {
  readonly log: HostLogger;
  readonly ids: HostIds;
  /** 只在需要结构化失败结果的入口接入，保留其他宿主原始异常。 */
  readonly turnFailure?: (error: unknown, partial: AgentResult) => Error;
  readonly workspace: string;
  readonly checkpoints: CheckpointManagerPort;
  readonly longHorizon: LongHorizonPort;
  readonly environment: NodeJS.ProcessEnv;
  readonly injector: {
    open(recorder: SessionRecorder, history: AppendOnlyEventLog, prompt: string, sessionId: string): void;
  };
  openEffects(sessionId: string): EffectJournalPort;
  assemble(deps: AgentStepAssemblerDeps, turn: TurnInput): TurnRunner;
}
