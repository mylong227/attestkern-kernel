
/** 流式累积中的一个工具调用槽位（`partial` 为尚未解析的参数 JSON 片段）。 */
export interface ToolStreamBlock {
  id?: string | undefined;
  name?: string | undefined;
  partial: string;
}
