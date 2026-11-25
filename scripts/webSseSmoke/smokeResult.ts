
/** 冒烟观测结果。 */
export interface SmokeResult {
  /** 收到的 SSE 帧数。 */
  frames: number;
  /** 出现过的事件类型（字典序）。 */
  types: string[];
  /** 最终助手回复文本。 */
  finalText: string;
}
