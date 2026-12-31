import type { AgentResult } from '../../contracts/ports/runtime/agent/agentResult.ts';
import { Agent } from '../composition/agent.ts';
import { TaskError } from './taskError.ts';

/** 将任务实例的执行异常和最终会话事实放在同一异常链上。 */
export class TaskAgent extends Agent {
  protected override get turnFailure(): (cause: unknown, partial: AgentResult) => Error {
    return (cause, partial) => new TaskError(cause, partial.sessionId, partial);
  }
}
