/** 每个进程只为仍有临时文件的沙箱保留一个退出监听。 */
export class SandboxExitCleanup {
  private readonly owners = new Set<{ dispose(): void }>();
  private readonly events: Pick<NodeJS.EventEmitter, 'once' | 'removeListener'>;

  public constructor(events: SandboxExitCleanup['events']) {
    this.events = events;
  }

  public track(owner: { dispose(): void }): void {
    if (this.owners.size === 0) this.events.once('exit', this.cleanup);
    this.owners.add(owner);
  }

  public release(owner: { dispose(): void }): void {
    if (this.owners.delete(owner) && this.owners.size === 0) {
      this.events.removeListener('exit', this.cleanup);
    }
  }

  private readonly cleanup = (): void => {
    const pending = [...this.owners];
    this.owners.clear();
    for (const owner of pending) owner.dispose();
  };
}

// 平台装配入口。两个后端共用进程的 exit 事件，最后一个工件释放后解除监听。
export const processSandboxCleanup = new SandboxExitCleanup(process);
