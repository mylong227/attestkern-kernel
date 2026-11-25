
/** 一帧 SSE（`event` 缺省为 `message`）。 */
export interface McpSseFrame {
  /** SSE 事件名（缺省 `message`）。 */
  readonly event?: string | undefined;
  /** `data:` 行的内容（JSON 文本）。 */
  readonly data: string;
}
