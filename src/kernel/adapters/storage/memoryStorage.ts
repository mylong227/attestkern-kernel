import type { StoragePort } from '../../../contracts/ports/memory/storage/storagePort.ts';
import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import { AsyncOperationQueue } from '../../util/concurrency/asyncOperationQueue.ts';
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';

/** 内存存储适配器：会话事件仅存于进程内（不落盘）。 */
export class MemoryStorage implements StoragePort {
  private readonly operations = new AsyncOperationQueue();

  public withSessionLock<T>(_sessionId: string, operation: () => Promise<T>): Promise<T> {
    return this.operations.run(operation);
  }
  /** 适配器标识：用于端口注册与诊断日志归组（固定值 'memory'，不落盘）。 */
  public readonly name = 'memory';

  /** 会话事件桶：sessionId → 事件数组（整存整取，进程退出即丢失）。 */
  private readonly buckets = new Map<string, SessionEvent[]>();

  /** 保存会话事件。
   * @param sessionId 会话标识（桶键）。
   * @param events 完整事件列表（浅拷贝后整体覆盖旧值）。
   
   * @returns 无返回值。
   */
  public async save(sessionId: string, events: readonly SessionEvent[]): Promise<void> {
    return this.withSessionLock(sessionId, async () => { this.buckets.set(sessionId, [...events]); });
  }

  /** 加载会话事件（不存在返回空）。
   * @param sessionId 会话标识。
   * @returns 保存时的事件数组；会话不存在时为空数组。
   */
  public async load(sessionId: string): Promise<readonly SessionEvent[]> {
    return this.withSessionLock(sessionId, async () => this.buckets.get(sessionId) ?? []);
  }

  /**
   * 列出会话 id（排除检查点等合成键）。
   * @returns 会话 id（字典序）。
   */
  public async listSessions(): Promise<readonly string[]> {
    return [...this.buckets.keys()]
      .filter((id) => id !== '' && !id.startsWith('checkpoint:') && !id.startsWith('checkpoint_index:'))
      .sort();
  }

  /**
   * **追加**会话事件（G7）：只把 `fromCount` 之后的尾部推入桶，不再整桶覆盖。
   *
   * 前缀校验：桶内条数必须等于调用方声明。语义**故意不做"尽力追加"**——内存后端看似不会错位，
   * 但契约一致性比省一次判断重要：若这里悄悄容忍，调用方的 `lastSavedCount` 与实际内容一旦分叉，
   * 错位会一路带到落盘后端。
   * @param sessionId 会话标识（桶键）。
   * @param events 完整事件列表（只追加 `fromCount` 之后的部分）。
   * @param fromCount 调用方声明的"桶内已有条数"。
   * @returns 无返回值；校验失败时抛错。
   */
  public async append(
    sessionId: string,
    events: readonly SessionEvent[],
    fromCount: number,
  ): Promise<void> {
    return this.withSessionLock(sessionId, () => this.appendCommitted(sessionId, events, fromCount));
  }

  private async appendCommitted(
    sessionId: string, events: readonly SessionEvent[], fromCount: number,
  ): Promise<void> {
    // 桶不存在时必须**先登记**再 push：旧实现 `?? []` 建的是临时数组，push 完就丢，
    // `append(id, [...], 0)` 会静默成功却什么都没存（2026-11-06 修复，ST-1）。
    let bucket = this.buckets.get(sessionId);
    if (bucket === undefined) {
      bucket = [];
      this.buckets.set(sessionId, bucket);
    }
    if (bucket.length !== fromCount) {
      throw new AttestError(ErrorCode.VERIFICATION_FAILED, 
        `memory 追加前置校验失败：桶内条数与声明不符（桶内=${String(bucket.length)}，声明=${String(fromCount)}）`,
      );
    }
    for (const event of events.slice(fromCount)) {
      bucket.push(event);
    }
  }
}
