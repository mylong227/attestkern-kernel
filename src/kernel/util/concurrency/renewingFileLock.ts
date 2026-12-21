import type { FileLock } from './fileLock.ts';

/** 一次持锁对应一个心跳，失主或主动释放时停止续租。 */
export class RenewingFileLock {
  /** 心跳定时器（持锁期间存在）。 */
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  /** 本实例是否持有锁。 */
  private held = false;

  public constructor(private readonly lock: FileLock, private readonly onLost?: () => void) {}

  /** 只尝试一次。等待和取消由调用方决定。 */
  public tryAcquire(): boolean {
    if (!this.lock.tryAcquire()) return false;
    this.held = true;
    this.startHeartbeat();
    return true;
  }

  /**
   * 释放锁并停止心跳（幂等）。
   * @returns 无返回值。
   */
  public release(): void {
    this.stopHeartbeat();
    if (this.held) {
      this.held = false;
      this.lock.release();
    }
  }

  /**
   * 启动续租心跳；`renew()` 返回 false（已被接管）时自动停止。
   * @returns 无返回值。
   */
  private startHeartbeat(): void {
    this.stopHeartbeat();
    const every = Math.max(50, Math.floor(this.lock.leaseMsOf() / 3));
    this.heartbeat = setInterval(() => {
      if (!this.lock.renew()) {
        this.stopHeartbeat();
        this.onLost?.();
      }
    }, every);
    // 不阻止进程退出（测试/CLI 收尾时定时器不应成为活跃句柄）。
    this.heartbeat.unref?.();
  }

  /**
   * 停止心跳（幂等）。
   * @returns 无返回值。
   */
  private stopHeartbeat(): void {
    if (this.heartbeat !== undefined) {
      clearInterval(this.heartbeat);
      this.heartbeat = undefined;
    }
  }
}
