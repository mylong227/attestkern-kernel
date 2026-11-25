
/** 一个「有调用、无结果」的悬空工具调用。 */
export interface InterruptedToolCall {
  readonly callId: string;
  readonly name: string;
}
