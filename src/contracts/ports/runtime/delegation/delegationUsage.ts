
/** 运行时调用预算（每个 Agent/子代理一份；并发由单线程事件循环串行化）。 */
export interface DelegationUsage {
  used: number;
  readonly maxCalls?: number | undefined;
}
