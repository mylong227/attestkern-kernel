
/** 流式累积中的工具调用槽位（`partial` 为尚未解析的参数片段，见 `mergeToolCalls`）。 */
export interface PipelineToolCall {
  /** 合成 id（唯一；配对 `tool_call` 与 `tool_result`）。 */
  id: string;
  /** 函数名。 */
  name: string;
  /** 已成形的参数（对象型 arguments 直接落定；用 `partial` 时为初始空对象）。 */
  arguments: Record<string, unknown>;
  /** 分片累积的原始参数文本；流结束时只解析一次。 */
  partial?: string | undefined;
}
