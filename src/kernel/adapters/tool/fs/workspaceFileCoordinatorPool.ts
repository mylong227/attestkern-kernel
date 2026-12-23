import { resolve } from 'node:path';
import { WorkspaceFilePath } from './workspaceFilePath.ts';
import type { WorkspaceFileCoordinatorStats } from './workspaceFileCoordinator/workspaceFileCoordinatorStats.ts';
import type { WorkspaceFileCoordinatorOptions } from './workspaceFileCoordinator/workspaceFileCoordinatorOptions.ts';

/** 按规范路径持有工作区账本和锁。在途读写结束前不能换掉对应实例。 */
export class WorkspaceFileCoordinatorPool<T extends { stats(): WorkspaceFileCoordinatorStats }> {
  private readonly coordinators = new Map<string, T>();
  private readonly maxRoots: number;
  private readonly create: (root: string, options: WorkspaceFileCoordinatorOptions) => T;

  public constructor(maxRoots: number, create: WorkspaceFileCoordinatorPool<T>['create']) {
    this.maxRoots = maxRoots;
    this.create = create;
  }

  /**
   * 取工作区协调器（同一根返回同一实例；第一次调用决定选项）。
   * @param root 工作区根。
   * @param options 等待/租约参数（仅首次生效）。
   * @returns 协调器。
   */
  public of(
    root: string,
    options: WorkspaceFileCoordinatorOptions = {},
  ): T {
    const absolute = resolve(root);
    const cacheKey = WorkspaceFilePath.keyOf(absolute);
    const existing = this.coordinators.get(cacheKey);
    if (existing !== undefined) {
      // 命中即续命（Map 插入序即 LRU 顺序）。
      this.coordinators.delete(cacheKey);
      this.coordinators.set(cacheKey, existing);
      return existing;
    }
    this.evictIdleIfNeeded();
    const created = this.create(absolute, options);
    this.coordinators.set(cacheKey, created);
    return created;
  }

  /**
   * 超上限时淘汰最旧的**完全空闲**协调器（2026-11-10 内存审计）。
   * @returns 无返回值。
   */
  private evictIdleIfNeeded(): void {
    while (this.coordinators.size >= this.maxRoots) {
      let victimKey: string | undefined;
      for (const [key, coordinator] of this.coordinators) {
        if (this.isIdle(coordinator)) {
          victimKey = key;
          break;
        }
      }
      // 全部活跃时循环无法取得淘汰对象；守卫只为类型收口（语义上即「暂时超限」）。
      if (victimKey === undefined) return; // 全部活跃：宁可暂时超限，也不制造两个账本
      this.coordinators.delete(victimKey);
    }
  }

  /**
   * 协调器是否完全空闲（无读者/写者/等待者/在飞读）。
   * @param coordinator 协调器。
   * @returns 空闲为 true。
   */
  private isIdle(coordinator: T): boolean {
    const { locks, inflightReads } = coordinator.stats();
    return (
      locks.readers === 0 &&
      locks.writers === 0 &&
      locks.waiters === 0 &&
      inflightReads === 0
    );
  }

  /**
   * 进程内缓存的协调器数量（观测/判据用）。
   * @returns 当前缓存条数。
   */
  public cachedRootCount(): number {
    return this.coordinators.size;
  }

  public forget(root?: string): void {
    const target = root === undefined ? undefined : WorkspaceFilePath.keyOf(resolve(root));
    for (const [key, coordinator] of this.coordinators) {
      if (target !== undefined && key !== target) continue;
      if (this.isIdle(coordinator)) this.coordinators.delete(key);
    }
  }
}
