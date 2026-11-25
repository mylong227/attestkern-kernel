
/** 非流式响应读取结果：解析后的 JSON（unknown）与原始文本（错误摘要用）。 */
export interface ModelResponsePayload {
  /** `JSON.parse` 后的响应体；形状由各协议自行收窄。 */
  readonly body: unknown;
  /** 响应体原始文本（截断后进错误摘要，便于定位畸形来源）。 */
  readonly text: string;
}
