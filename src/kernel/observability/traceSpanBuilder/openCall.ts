
/** 尚未闭合的工具调用。 */
export interface OpenCall {
  /** 工具名。 */
  readonly name: string;
  /** 起始时间（毫秒）。 */
  readonly startMs: number;
}
