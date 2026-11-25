
/** 流式累积中的工具调用（arguments 可变，便于同 id 帧合并）。 */
export interface GeminiStreamCall {
  /** 调用 id。 */
  id: string;
  /** 函数名。 */
  name: string;
  /** 已合并参数。 */
  arguments: Record<string, unknown>;
}
