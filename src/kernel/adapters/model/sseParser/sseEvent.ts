
/** 单个 SSE 事件。 */
export interface SseEvent {
  readonly event: string;
  readonly data: string;
}
