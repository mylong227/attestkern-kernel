
/** 一处可打断点的候选位置：消息下标 + 消息内的 block 锚点（字符串内容无锚点）。 */
export interface BreakpointSite {
  /** 消息在数组中的下标。 */
  readonly index: number;
  /** 消息内要挂断点的 block 下标；字符串内容（整体包成一个 block）时为 undefined。 */
  readonly anchor: number | undefined;
}
