import type { AgentResult } from '../../contracts/ports/runtime/agent/agentResult.ts';

/** 公开 Agent 的可选钩子。旧宿主不传时保留原始异常与既有行为。 */
export interface AgentHooks {
  /** 回合异常出口：把失败与同一把会话锁内已保存的事实绑定为单个 Error；只有任务入口注入。 */
  readonly turnFailure?: (error: unknown, partial: AgentResult) => Error;
}
