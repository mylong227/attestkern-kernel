import type { SessionEvent } from '../../runtime/event/sessionEvent.ts';
import type { TaintSnapshot } from './taintSnapshot.ts';

/**
 * 会话级增量污点折叠器（M120）：吸收新事件、产出只读快照。
 *
 * 实现须 append-only 增量（每批只折新事件；事件流收缩时全量重折，保守方向），
 * 与全史重建逐位等价——语义单源由实现负责，core 只经本端口消费。
 */
export interface TaintAccumulatorPort {
  /**
   * 增量折叠一批会话事件。
   * @param events 会话事件（按发生序；只应传入新事件）。
   * @returns 折叠后的污点快照。
   */
  apply(events: readonly SessionEvent[]): TaintSnapshot;
}
