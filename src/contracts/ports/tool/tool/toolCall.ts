/** 模型发起的工具调用。 */
export interface ToolCall {
  readonly id: string;
  readonly name: string;
  readonly arguments: Record<string, unknown>;
  /** 参数 JSON 不可修复时的错误说明：执行器在任何门禁前拒绝并补配对失败结果。 */
  readonly parseError?: string | undefined;
  /** 参数 JSON 曾被自动修复（截断/补括号）：写类工具必须 fail-closed，不得按正常调用执行。 */
  readonly repaired?: boolean | undefined;
  /** 归一后的思考签名（新代码只读这里；`thoughtSignature` 保留兼容）。 */
  readonly thinkingSignature?: string | undefined;
  /** @deprecated 用 `thinkingSignature`。Gemini 调用携带的思考签名，落事件并供下一轮回传。 */
  readonly thoughtSignature?: string | undefined;
}
