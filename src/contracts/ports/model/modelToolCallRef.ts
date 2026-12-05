/** 模型返回的工具调用引用。 */
export interface ModelToolCallRef {
  readonly id: string;
  readonly name: string;
  readonly arguments: Record<string, unknown>;
  /** 参数 JSON 不可修复时的错误说明（见 `ToolCall.parseError`）。 */
  readonly parseError?: string | undefined;
  /** 参数 JSON 曾被自动修复（见 `ToolCall.repaired`）。 */
  readonly repaired?: boolean | undefined;
  /** 归一后的思考签名（新代码只读这里；`thoughtSignature` 保留兼容）。 */
  readonly thinkingSignature?: string | undefined;
  /** @deprecated 用 `thinkingSignature`。Gemini 函数调用的思考签名，下一轮原样回传。 */
  readonly thoughtSignature?: string | undefined;
}
