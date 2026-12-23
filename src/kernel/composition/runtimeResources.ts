/** 单次启动取得的资源由同一个运行时按逆序释放，失败回滚和正常关闭共用这条路径。 */
export class RuntimeResources {
  private readonly releases: Array<() => void | Promise<void>> = [];
  private closing?: Promise<void>;

  public retain(release: () => void | Promise<void>): void {
    this.releases.push(release);
  }

  public close(): Promise<void> {
    this.closing ??= Promise.resolve().then(() => this.releaseAll());
    return this.closing;
  }

  private async releaseAll(): Promise<void> {
    const errors: unknown[] = [];
    for (const release of this.releases.reverse()) {
      try {
        await release();
      } catch (error) {
        errors.push(error);
      }
    }
    this.releases.length = 0;
    if (errors.length > 0) throw errors[0];
  }
}
