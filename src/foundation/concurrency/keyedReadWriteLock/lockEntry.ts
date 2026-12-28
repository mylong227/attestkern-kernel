import type { LockMode } from './lockMode.ts';
import type { LockRelease } from './lockRelease.ts';
import type { Waiter } from './waiter.ts';

/** 单个资源的持有状态与先进先出等待队列。 */
export class LockEntry {
  public readers = 0;
  public writer = false;
  private readonly queue: Waiter[] = [];

  public get waiting(): number {
    return this.queue.length;
  }

  public enqueue(waiter: Waiter): void {
    this.queue.push(waiter);
  }

  public remove(waiter: Waiter): boolean {
    const index = this.queue.indexOf(waiter);
    if (index < 0) return false;
    this.queue.splice(index, 1);
    return true;
  }

  /** 释放后先授予连续读者。grant 同步更新持有计数，只有无读者时才授予写者。 */
  public drain(grant: (mode: LockMode) => LockRelease): void {
    if (this.writer) return;
    while (this.queue[0]?.mode === 'read') {
      const head = this.queue.shift()!;
      if (!head.settled) head.resolve(grant('read'));
    }
    if (this.readers === 0 && this.queue[0]?.mode === 'write') {
      const head = this.queue.shift()!;
      if (!head.settled) head.resolve(grant('write'));
    }
  }
}
