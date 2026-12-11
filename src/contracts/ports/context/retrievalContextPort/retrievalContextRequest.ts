import type { SessionEvent } from '../../runtime/event/sessionEvent.ts';

/** 一次供给请求。 */
export interface RetrievalContextRequest {
  /** 会话事件日志（查询派生输入；只读，实现不得改写）。 */
  readonly events: readonly SessionEvent[];
  /**
   * 预派生查询（可选）：调用方已用同一派生器算过（与 repo-map/工具暴露共享单次扫描）
   * 时直传，实现跳过重复派生；缺省由实现从 events 派生（口径不变）。
   */
  readonly query?: string | undefined;
}
