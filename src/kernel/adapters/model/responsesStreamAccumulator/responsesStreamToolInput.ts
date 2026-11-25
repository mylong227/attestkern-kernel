
/** 一个流内 function_call 项的参数累积槽位。 */
export interface ResponsesStreamToolInput {
  /** 输出项 id（`item.id`，delta 事件用 `item_id` 对应）。 */
  readonly itemId: string | undefined;
  /** 工具调用 id（与后续 function_call_output 配对）。 */
  readonly callId: string | undefined;
  /** 工具名。 */
  readonly name: string | undefined;
  /** 已累积的参数 JSON 片段（随 delta 追加）。 */
  partial: string;
}
