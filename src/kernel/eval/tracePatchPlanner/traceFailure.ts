
/** 一条失败证据。 */
export interface TraceFailure {
  /** 工具名（缺省 unknown）。 */
  readonly tool: string;
  /** 截断后的证据（≤400 字符；不把整段日志塞进计划）。 */
  readonly excerpt: string;
}
