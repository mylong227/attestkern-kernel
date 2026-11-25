
/** 一条工具调用（同一 callId 的重复事件已聚合）的结构化视图。 */
export interface ToolCallEntry {
  /** 配对键（字符串，可能为空串）。 */
  readonly callId: string;
  /** 工具名：最后一次**带名字**的调用事件所给；`undefined` 表示该 callId 从未带过名字。 */
  readonly name: string | undefined;
  /** 首次出现的事件下标（切片内升序 = 模型顺序）。 */
  readonly index: number;
  /** 同一 callId 的调用事件条数（> 1 表示日志里出现了重复 id，如实上报）。 */
  readonly occurrences: number;
}
