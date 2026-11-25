
/** 台账链完整性报告（语义同 `TelemetryChainReport`，但本链无「旧格式」态：恒可验证）。 */
export interface PromotionLedgerVerifyReport {
  /** 链完整性：true = 完整；false = 被篡改（含中间条目被改/删）。 */
  readonly ok: boolean;
  /** 参与校验的条目数。 */
  readonly count: number;
  /** 首个断裂处 seq（ok=false 时有值）。 */
  readonly brokenAt?: number | undefined;
  /** 断裂原因（ok=false 时有值）。 */
  readonly reason?: string | undefined;
}
