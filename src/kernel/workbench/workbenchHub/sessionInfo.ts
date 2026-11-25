
/** 会话注册表条目（`GET /api/sessions` 的数据源）。 */
export interface SessionInfo {
  readonly sessionId: string;
  /** 可变记账（emit 累计）。 */
  eventCount: number;
  /** 可变记账（高水位 seq；旧存档无 seq 时为 undefined）。 */
  lastSeq?: number | undefined;
  readonly startedAt: string;
  /** 最近一次活动时刻（epoch ms；缓冲淘汰的 LRU 判据）。 */
  lastActivityAt: number;
}
