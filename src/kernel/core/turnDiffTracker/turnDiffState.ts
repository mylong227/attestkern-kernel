
/** 单个会话的回合级变更状态。 */
export interface TurnDiffState {
  /** 各路径首次写入前的内容快照（null = 新建文件），diff 的 before 侧。 */
  readonly baseline: Map<string, string | null>;
  /** 各路径最新一次精确写入后的内容，null 表示已删除，与空文件不同。 */
  readonly current: Map<string, string | null>;
  /** 追踪有效性：出现不可精确追踪的变更时永久失效（直到该会话 `reset()`）。 */
  readonly backups: Map<string, string>;
  valid: boolean;
}
