
/** 摘要构建所需的最小事件形状（`ParsedLine` 与 `SessionEvent` 都结构兼容）。 */
export interface SummaryEvent {
  /** 事件类型（缺失视为忽略）。 */
  readonly type?: string;
  /** 事件时间戳（ISO 串）。 */
  readonly timestamp?: string;
  /** 事件载荷（形状未知，构建器内部按对象判定）。 */
  readonly payload?: unknown;
}
