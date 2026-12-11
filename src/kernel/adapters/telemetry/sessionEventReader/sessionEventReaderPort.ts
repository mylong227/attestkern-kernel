import type { SessionEvent } from '../../../../contracts/ports/runtime/event/sessionEvent.ts';

/**
 * 会话事件源（会话 id → 事件流）。
 */
export interface SessionEventReaderPort {
  /**
   * 读取某会话的全部事件。
   * @param sessionId 会话 id（须匹配 `^[A-Za-z0-9_-]{1,128}$`）
   * @returns 事件流（文件序）；id 非法 / 文件缺失 / 不可读 / 损坏时为空数组
   */
  load(sessionId: string): Promise<readonly SessionEvent[]>;
}
