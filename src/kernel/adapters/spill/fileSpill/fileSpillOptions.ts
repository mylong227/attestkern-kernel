
/** 文件外溢保留选项。 */
export interface FileSpillOptions {
  /**
   * 保留的外溢文件上限（个，默认 {@link DEFAULT_SPILL_MAX_FILES}）。
   *
   * 为什么必须有上限：外溢发生的时机是「工具输出很大」，而大型构建/测试历史里这种事**反复发生**，
   * 此前的实现只写不删 ⇒ `.omniharness/spill` 无界增长（单文件可达 MB 级）。
   * 回收策略取「按 mtime 删最旧」：`spill_read` 的现实用法是**同一回合内回读**，最旧的先被淘汰；
   * 被淘汰的 id 再读会得到 `undefined`（与「不存在」同语义，fail-closed，且会告警）。
   * `0` 或负数表示**不按条数回收**（仍受 `maxBytes` 约束）。
   */
  readonly maxFiles?: number | undefined;
  /**
   * 总字节上限（默认 {@link DEFAULT_SPILL_MAX_BYTES}）。
   *
   * 只限条数不够：512 个 10 MB 的输出仍是 5 GB。按 mtime 淘汰最旧，**至少保留最新一份**
   * （否则刚写的外溢立刻不可读，等于功能失效）。
   */
  readonly maxBytes?: number | undefined;
}
