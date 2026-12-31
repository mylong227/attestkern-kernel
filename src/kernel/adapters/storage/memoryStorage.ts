import { isDeepStrictEqual } from 'node:util';
import { SessionFileCodec } from './sessionFileCodec.ts';
import { SessionEventValidator } from './sessionEventValidator.ts';
import type { StoragePort } from '../../../contracts/ports/memory/storage/storagePort.ts';
import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import { AsyncOperationQueue } from './asyncOperationQueue.ts';
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';

/** 内存存储适配器：会话事件仅存于进程内（不落盘）。 */
export class MemoryStorage implements StoragePort {
  private readonly operations = new AsyncOperationQueue();

  public withSessionLock<T>(sessionId: string, operation: () => Promise<T>): Promise<T> {
    return this.operations.run(sessionId, operation);
  }
  /** 适配器标识：用于端口注册与诊断日志归组（固定值 'memory'，不落盘）。 */
  public readonly name = 'memory';
  public readonly atomicAppend = true;

  /** 会话事件桶：sessionId → 事件数组（整存整取，进程退出即丢失）。 */
  private readonly buckets = new Map<string, { events: SessionEvent[]; token: symbol }>();
  private readonly emptyToken = Symbol();

  public historyToken(sessionId: string): symbol {
    return this.buckets.get(sessionId)?.token ?? this.emptyToken;
  }

  /** 保存会话事件。
   * @param sessionId 会话标识（桶键）。
   * @param events 完整事件列表（深拷贝后整体覆盖旧值）。
   * @returns 无返回值。
   */
  public async save(sessionId: string, events: readonly SessionEvent[]): Promise<void> {
    return this.withSessionLock(sessionId, async () => {
      this.buckets.set(sessionId, { events: structuredClone([...events]), token: Symbol() });
    });
  }

  /** 加载会话事件（不存在返回空）。
   * @param sessionId 会话标识。
   * @returns 保存时的事件数组；会话不存在时为空数组。
   */
  public async load(sessionId: string): Promise<readonly SessionEvent[]> {
    return this.withSessionLock(sessionId, async () => structuredClone(this.buckets.get(sessionId)?.events ?? []));
  }

  /**
   * 列出会话 id（排除检查点等合成键）。
   * @returns 会话 id（字典序）。
   */
  public async listSessions(): Promise<readonly string[]> {
    return [...this.buckets.keys()]
      .filter((id) => SessionFileCodec.visible(id) && id !== '' && !id.startsWith('checkpoint:') && !id.startsWith('checkpoint_index:'))
      .sort();
  }

  /** 在同一临界区验证前缀并仅复制新增事件。 */
  public async append(sessionId: string, events: readonly SessionEvent[], fromCount: number): Promise<void> {
    return this.withSessionLock(sessionId, async () => {
      const bucket = this.buckets.get(sessionId)?.events ?? [];
      if (bucket.length !== fromCount || events.length < fromCount ||
          !isDeepStrictEqual(bucket, events.slice(0, fromCount))) {
        throw new AttestError(ErrorCode.VERIFICATION_FAILED,
          `memory 追加前置校验失败（桶内=${bucket.length}，声明=${fromCount}）`);
      }
      const tail = structuredClone(events.slice(fromCount));
      SessionEventValidator.assertAppend(bucket, tail);
      for (const event of tail) bucket.push(event);
      this.buckets.set(sessionId, { events: bucket, token: Symbol() });
    });
  }
}
