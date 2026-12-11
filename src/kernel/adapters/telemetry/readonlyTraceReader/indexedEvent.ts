import type { SessionEvent } from '../../../../contracts/ports/runtime/event/sessionEvent.ts';

/** 带源下标的事件（seq 语义的载体：下标属于**源事件流**，与过滤无关）。 */
export interface IndexedEvent {
  /** 源事件。 */
  readonly event: SessionEvent;
  /** 该事件在源事件流内的下标。 */
  readonly index: number;
}
