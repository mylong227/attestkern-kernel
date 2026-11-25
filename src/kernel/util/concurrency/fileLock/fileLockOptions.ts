
/** 自旋等待与租约参数。 */
export interface FileLockOptions {
  /** 单次等待切片（毫秒）。 */
  readonly sliceMs?: number;
  /** 最多等多久（毫秒）：到点就放弃（降级），不无限等。 */
  readonly waitMs?: number;
  /** 租约时长（毫秒）：超过它没被持有者刷新即视为陈旧、可接管。 */
  readonly leaseMs?: number;
  /**
   * 锁目录的**完整路径**（可选）。缺省用 `<targetPath>.lock`。
   *
   * 为什么需要覆盖：工具级文件锁不能把 `<file>.lock` 丢在用户工作区里（会污染 `git status`、
   * 被 `grep/glob` 当成产物）。调用方把它指到 `<workspace>/.omniharness/locks/<hash>` 即可。
   */
  readonly lockDir?: string;
}
