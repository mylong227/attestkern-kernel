
/** 六分区之一：会话。 */
export interface SessionsHealthDetail extends Record<string, unknown> {
  /** 在跑会话 id（哨兵只读，不取消）。 */
  readonly running: readonly string[];
}
