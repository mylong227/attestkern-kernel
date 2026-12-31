import { ApprovalTimeout } from './approvalTimeout.ts';
import type { LiveEventSourceEntry } from './checkpointManager/liveEventSourceEntry.ts';
import type { StoragePort } from '../../contracts/ports/memory/storage/storagePort.ts';
import { ErrorMessage } from '../../foundation/errorMessage.ts';
import { randomUUID } from 'node:crypto';
import type { LiveSessionRewindPort } from '../../contracts/ports/runtime/liveSessionRewindPort.ts';
import type { HostLogger } from '../../contracts/ports/host/hostLogger.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/**
 * Agent 和检查点工具按存储实例共享登记，存储释放后不保留引用。
 *
 * 实例由 {@link LiveSessionRewindRegistryFactory} 按 scope 持有与创建——本类无静态可变字段、
 * 无 reset 后门。同一 storage 恒取同一实例（checkpoint 工具与在跑会话必须看到同一份内存
 * 事件源，否则回滚只改磁盘、下一步 write-behind 把回滚覆盖回去）。
 */
export class LiveSessionRewindRegistry implements LiveSessionRewindPort {
  public constructor(private readonly diagnostics?: Pick<HostLogger, 'warn'>, private readonly now: () => number = Date.now) {}

  private readonly sources = new Map<string, LiveEventSourceEntry>();
  public readonly volatileScope = randomUUID();
  private readonly executing = new Set<string>();
  private readonly rollbackPreviews = new Map<string, { key: string; proof: string; issuedAt: number }>();

  /** 同一存储作用域内每个会话只保留最后一次成功预览的摘要。失效或重启后须重新预览。 */
  public rememberRollbackPreview(sessionId: string, key: string, proof: string): void {
    this.rollbackPreviews.delete(sessionId);
    if (this.rollbackPreviews.size >= 128) {
      const first = this.rollbackPreviews.keys().next();
      if (!first.done) this.rollbackPreviews.delete(first.value);
    }
    this.rollbackPreviews.set(sessionId, { key, proof, issuedAt: this.now() });
  }

  public consumeRollbackPreview(sessionId: string, key: string): string | null {
    const value = this.rollbackPreviews.get(sessionId);
    this.rollbackPreviews.delete(sessionId);
    if (!value || value.key !== key) return null;
    const elapsed = this.now() - value.issuedAt;
    return elapsed >= 0 && elapsed < ApprovalTimeout.DEFAULT_MS ? value.proof : null;
  }

  /** 会话执行与离线迁移共用存储租约，持久化前可再次确认归属。 */
  public async exclusive<T>(storage: StoragePort, sessionId: string, run: (guard: () => void) => Promise<T>, onLost?: () => void): Promise<T> {
    if (this.executing.has(sessionId)) throw new AttestError(ErrorCode.SESSION_BUSY, '同名会话正在执行');
    this.executing.add(sessionId);
    let lost = false;
    const guard = (): void => {
      if (lost) throw new AttestError(ErrorCode.CONFLICT, '会话租约失效');
    };
    try {
      const unlock = storage.reserveCreation ? await storage.reserveCreation(sessionId, () => { lost = true; onLost?.(); }) : undefined;
      try {
        guard();
        return await run(guard);
      } finally { unlock?.(); }
    } finally { this.executing.delete(sessionId); }
  }

  public sourceOf(id: string): LiveEventSourceEntry['source'] | undefined {
    return this.sources.get(id)?.source;
  }

  public boundaryOf(id: string) {
    return this.sources.get(id)?.boundary?.();
  }

  public attach(id: string, entry: LiveEventSourceEntry): void {
    const current = this.sources.get(id);
    if (current && current.owner !== entry.owner) throw new AttestError(ErrorCode.SESSION_BUSY, '该存储已有同名会话在运行');
    this.sources.set(id, entry);
  }

  public detach(id: string, owner: object): void {
    if (this.sources.get(id)?.owner === owner) this.sources.delete(id);
  }

  /** sessionId → 回卷回调（回调由在跑会话自身提供，登记表不持有事件流）。 */
  private readonly sessions = new Map<string, (size: number) => Promise<void>>();

  /**
   * 登记一个在跑会话的回卷回调（会话启动时调用）。
   * @param sessionId 会话 ID。
   * @param rewinder 把该会话事件流截断到给定长度的回调。
   * @returns 无返回值。
   */
  public register(sessionId: string, rewinder: (size: number) => Promise<void>): void {
    this.sessions.set(sessionId, rewinder);
  }

  /**
   * 反注册（会话结束时调用）；仅当登记项仍是 `rewinder` 本身时才删除。
   * @param sessionId 会话 ID。
   * @param rewinder 登记时传入的同一函数引用。
   * @returns 无返回值。
   */
  public unregister(sessionId: string, rewinder: (size: number) => Promise<void>): void {
    if (this.sessions.get(sessionId) === rewinder) {
      this.sessions.delete(sessionId);
    }
  }

  /**
   * 已登记的在跑会话数（观测/测试用）。
   * @returns 登记表条目数。
   */
  public size(): number {
    return this.sessions.size;
  }

  /**
   * 回卷指定会话的事件流到 `size` 条。
   * @param sessionId 目标会话 ID。
   * @param size 截断后保留的事件条数。
   * @returns 是否命中在跑会话（未命中 = 磁盘回滚已足够，非失败）。
   */
  public async rewind(sessionId: string, size: number): Promise<boolean> {
    const rewinder = this.sessions.get(sessionId);
    if (rewinder === undefined) {
      return false;
    }
    try {
      await rewinder(size);
      return true;
    } catch (error) {
      // 端口契约：`false` 只表示「本进程没在跑该会话」，不是「回卷失败」。回卷失败意味着
      // 磁盘与内存已分叉（下一步落盘可能把回滚覆盖），必须抛错让调用方拒绝报「回滚成功」。
      this.diagnostics?.warn('session.rewind.failed', {
        sessionId,
        size,
        error: ErrorMessage.of(error),
      });
      throw new AttestError(ErrorCode.INTERNAL_ERROR, 
        `会话在跑但内存回卷失败（拒绝把回滚报告为成功）：${String(ErrorMessage.of(error))}`,
      );
    }
  }
}
