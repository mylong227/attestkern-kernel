import { AsyncLocalStorage } from 'node:async_hooks';

/** Serializes operations while allowing nested calls made by the current owner. */
export class AsyncOperationQueue {
  private readonly owner = new AsyncLocalStorage<{ active: boolean }>();
  private pending: Promise<void> = Promise.resolve();

  public run<T>(operation: () => Promise<T>): Promise<T> {
    if (this.owner.getStore()?.active === true) return operation();
    const result = this.pending.then(async () => {
      const token = { active: true };
      try {
        return await this.owner.run(token, operation);
      } finally {
        token.active = false;
      }
    });
    this.pending = result.then(() => undefined, () => undefined);
    return result;
  }
}
