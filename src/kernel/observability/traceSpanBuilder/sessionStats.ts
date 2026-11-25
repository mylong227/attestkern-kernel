
/** 会话累计统计（供汇总 span）。 */
export interface SessionStats {
  /** 会话 ID。 */
  sessionId: string;
  /** 最早事件时间（毫秒）。 */
  startMs: number;
  /** 最晚事件时间（毫秒）。 */
  endMs: number;
  /** 工具调用条数。 */
  toolCalls: number;
  /** 模型调用条数。 */
  modelCalls: number;
  /** 累计 token（模型未上报用量时不计，绝不臆造）。 */
  tokens: number;
}
