
/** 锁被存活进程持有（fail-closed 拒绝，不排队）。 */
export class PathLockHeldError extends Error {
  public readonly code = 'PATH_LOCK_HELD';

  /**
   * @param resource 资源名。
   * @param detail 可读细节（持锁者信息）。
   */
  public constructor(resource: string, detail: string) {
    super(`path lock held for ${resource}: ${detail}`);
    this.name = 'PathLockHeldError';
  }
}
