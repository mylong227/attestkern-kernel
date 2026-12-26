import { FairSessionScheduler, type FairSessionSchedulerOptions } from '../../util/api/scheduling.ts';

/** 相同资源名在同一池内共用调度器。运行或排队中的任务始终使用原调度器。 */
export class FairSessionSchedulerPool {
  private readonly sharedSchedulers = new Map<string, FairSessionScheduler>();

  /**
   * 取当前池共享的调度器（同一资源名返回同一实例；第一次调用决定选项）。
   * @param key 资源名（例如 `shell:<workspaceRoot>`）。
   * @param options 构造选项（仅首次生效）。
   * @returns 共享调度器。
   */
  public shared(key: string, options: FairSessionSchedulerOptions): FairSessionScheduler {
    const existing = this.sharedSchedulers.get(key);
    if (existing !== undefined) return existing;
    this.evictIdleShared();
    const created = new FairSessionScheduler(options);
    this.sharedSchedulers.set(key, created);
    return created;
  }

  /**
   * 超上限时淘汰最旧的空闲共享调度器。
   * @returns 无返回值。
   */
  private evictIdleShared(): void {
    while (this.sharedSchedulers.size >= FairSessionScheduler.MAX_SHARED_SCHEDULERS) {
      let victim: string | undefined;
      for (const [key, scheduler] of this.sharedSchedulers) {
        const { active, waiting } = scheduler.stats();
        if (active === 0 && waiting === 0) {
          victim = key;
          break;
        }
      }
      if (victim === undefined) return; // 全部活跃：宁可暂时超限，也不破坏公平性
      this.sharedSchedulers.delete(victim);
    }
  }

  /**
   * 释放已空闲的调度器。
   * @param key 资源名；缺省清空全部空闲项。
   * @returns 无返回值。
   */
  public forgetShared(key?: string): void {
    for (const [id, scheduler] of this.sharedSchedulers) {
      if (key !== undefined && key !== id) continue;
      const { active, waiting } = scheduler.stats();
      if (active === 0 && waiting === 0) this.sharedSchedulers.delete(id);
    }
  }
}
