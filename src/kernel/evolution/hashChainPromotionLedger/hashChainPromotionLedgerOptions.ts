import type { LedgerObserver } from "./ledgerObserver.ts";

/** 台账选项。 */
export interface HashChainPromotionLedgerOptions {
  /** 直接指定落盘文件路径（优先于 `dir`；缺省两者 = 纯内存链，不落盘）。 */
  readonly path?: string | undefined;
  /** 落盘目录（落盘为 `<dir>/ledger.jsonl`）。 */
  readonly dir?: string | undefined;
  /** ISO 时间戳注入点（缺省取当前时间；测试注入固定时钟保证确定性）。 */
  readonly now?: (() => string) | undefined;
  /** 观测回调（缺省 = 共享 logger；测试注入采集器以钉死观测行口径）。 */
  readonly observer?: LedgerObserver | undefined;
  /**
   * HMAC 密钥（可选，2026-11-07 审计 P1-15）：给出后链哈希升级为
   * `HMAC-SHA256(key, …)`，改写/重放整链需要密钥（裸 SHA256 链任何人都能重算）。
   *
   * **key 是链的属性**：写入与校验必须同 key；对已用裸 SHA256 落盘的旧链启用 HMAC
   * 会当场判「哈希不匹配」（fail-closed），旧链应继续无 key 使用或重新建账。
   */
  readonly hmacKey?: string | undefined;
  /**
   * 单行字节上限（可选；缺省 `HashChainPromotionLedger.MAX_LINE_BYTES` = 32 MiB）。
   *
   * 为什么可配：上限的**归因**必须可实测（测试用很小的上限触发 `LIMIT_EXCEEDED`，
   * 不必真写 32 MiB 文件）；运维也可在技能表确实更大时显式放宽。非法值 fail-closed
   * 回退缺省（不静默关掉读侧防线）。
   */
  readonly maxLineBytes?: number | undefined;
}
