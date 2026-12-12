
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
  /**
   * 断裂的**机读归因码**（ok=false 时有值）：
   * - `LIMIT_EXCEEDED`：单行超过账本上限（读侧**配置/上限**问题，不是篡改）；
   * - `STORAGE_CORRUPT`：非 JSON / 断链 / 序号不连续（内容被截断或手改）；
   * - `VERIFICATION_FAILED`：哈希不匹配（内容被改）。
   *
   * 分开归因的价值：`LIMIT_EXCEEDED` 的处置是「调大上限或分段写」，与「取证/回滚」
   * 完全不同——混成一句话会把正常业务规模误判成篡改（旧实现的实测缺陷）。
   */
  readonly code?: string | undefined;
}
