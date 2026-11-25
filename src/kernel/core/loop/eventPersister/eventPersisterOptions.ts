
export interface EventPersisterOptions {
  /** write-behind 批量延迟（ms），默认 200。0 = 禁用定时器（仅显式 flush）。 */
  readonly batchDelayMs?: number;
  readonly persistedEventCount?: number;
}
