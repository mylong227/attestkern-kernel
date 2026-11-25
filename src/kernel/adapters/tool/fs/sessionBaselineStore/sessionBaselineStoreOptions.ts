
/**
 * 会话基线文本存储（三方合并的「共同祖先」）。
 *
 * 为什么需要：`FileContentLedger` 原来只存内容哈希（能判断"变了"，但无法回答"哪里变了"）。
 * 真正的三方合并 `base + ours + theirs` 需要 base 的**全文**。这里按 `(路径, 会话)` 保存
 * 最近一次读/写到的工作副本，并有界（单条 ≤512 KiB、全局 ≤16 MiB、最多 4096 条）：
 * 超限只丢弃基线，不丢正确性——调用方会退回「拒绝并重读」的保守路径。
 */
export interface SessionBaselineStoreOptions {
  /** 全局字节上限（默认 16 MiB）。 */
  readonly maxBytes?: number | undefined;
  /** 单条文本字节上限（默认 512 KiB；超过则不保存基线）。 */
  readonly maxEntryBytes?: number | undefined;
  /** 最多条目数（默认 4096；超出按插入序淘汰）。 */
  readonly maxEntries?: number | undefined;
}
