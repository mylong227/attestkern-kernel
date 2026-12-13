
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
   * 每次 `rename` 尝试**之前**调用，参数为 0-based 次数。
   *
   * 两个用途：测试缝（抛错模拟 rename 失败）；生产 fencing（写租约在替换前一刻再核一次
   * 锁所有权，覆盖「写前 guard → 临时文件写入 → rename 重试」之间的接管窗口）。
   * 抛错即中止本次写入（不可重试错误直接穿透）。
   */
  readonly beforeRenameAttempt?: ((attempt: number) => void) | undefined;
}
