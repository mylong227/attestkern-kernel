
/** 写入选项。 */
export interface AtomicWriteOptions {
  /** 是否沿用目标文件已有权限位（POSIX；Windows 忽略）。缺省 true。 */
  readonly preserveMode?: boolean | undefined;
  /** 是否 `fsync`（临时文件 + POSIX 父目录）；默认 false（工作区文件可重建）。 */
  readonly durable?: boolean | undefined;
  /**
   * 显式写入权限位（POSIX；Windows 忽略）。给出时优先于 `preserveMode`：
   * 有界 JSONL 账本要求新建文件恒为 0600，不随目标旧权限漂移。
   */
  readonly mode?: number | undefined;
  /**
   * 测试缝（2026-11-08 审计 P1）：每次 `rename` 尝试**之前**调用，参数为 0-based 次数；
   * 抛错即模拟该次 rename 失败（错误带 `EPERM` 等可重试码时本类按正常退避重试）。
   * 生产调用方不传；提供它是为了真实触发「一次 rename 失败后仍成功」的判据。
   */
  readonly beforeRenameAttempt?: ((attempt: number) => void) | undefined;
}
