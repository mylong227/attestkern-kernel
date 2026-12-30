import { AsyncLocalStorage } from 'node:async_hooks';

/** Serializes operations while allowing nested calls made by the current owner. */
export class AsyncOperationQueue {
  private readonly owner = new AsyncLocalStorage<ReadonlyMap<string, { active: boolean }>>();
  private readonly pending = new Map<string, Promise<void>>();

  /** Same-session nested operations inherit the lock only while its owner is live. */
  public run<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const parent = this.owner.getStore();
    if (parent?.get(key)?.active) return operation();
    const previous = this.pending.get(key) ?? Promise.resolve();
    const result = previous.then(async () => {
      const token = { active: true };
      try {
        return await this.owner.run(new Map(parent).set(key, token), operation);
      } finally {
        token.active = false;
      }
    });
    const release = (): void => {
      if (this.pending.get(key) === tail) this.pending.delete(key);
    };
    const tail = result.then(release, release);
    this.pending.set(key, tail);
    return result;
  }
}
