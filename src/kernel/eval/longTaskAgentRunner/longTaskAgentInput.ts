
/** 一次 agent 运行的输入（隔离仓库绝对路径 + 任务元数据）。 */
export interface LongTaskAgentInput {
  /** 隔离仓库根（agent 只能在这里动手）。 */
  readonly workspaceRoot: string;
  /** 任务提示词。 */
  readonly prompt: string;
  /** 单次运行超时（毫秒，已乘 timeoutScale）。 */
  readonly timeoutMs: number;
  /** 回合 token 预算（任务声明）。 */
  readonly maxTokens: number;
}
