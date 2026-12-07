import type { MemoryExtractorPort } from '../../../contracts/ports/memory/memoryExtractor.ts';
import type { SessionEvent } from '../../../contracts/ports/runtime/event.ts';
import { log } from '../../util/logger.ts';

/**
 * 空闲时后台记忆固化（R3）。
 *
 * 与回合末即时蒸馏（`TurnRunner.consolidateMemory`）**共用同一抽取器与游标**：
 * 本类管「回合间空闲时段把未固化事件补齐」——触发条件由调用方（runtime close 前 /
 * 无在跑回合时）决定；单次有界（事件条数上限），可取消（abort 后游标不动，下次续跑）。
 * 游标即「已固化事件数」，由宿主经 `cursorStorage` 持久化（跨重启续跑；缺省实现可
 * 用内存 Map——进程内语义）。
 */
export class MemoryConsolidator {
  /** 单次固化的事件条数上限（有界：空闲任务不得无限吞事件）。 */
  public static readonly MAX_EVENTS_PER_RUN = 500;

  /**
   * @param extractor 记忆蒸馏端口（与回合末蒸馏**同一实例**；长期记忆落点由其内部持有）。
   * @param cursorStorage 游标存取（宿主可持久化；跨重启续跑）。
   */
  public constructor(
    private readonly extractor: MemoryExtractorPort | undefined,
    private readonly cursorStorage:
      | { load(): Promise<string>; save(value: string): Promise<void> }
      | undefined,
  ) {}

  /** 本 consolidator 是否可用（抽取器与游标存取齐备；longTerm 由抽取器内部消费，不单独要求）。 */
  public get available(): boolean {
    return this.extractor !== undefined && this.cursorStorage !== undefined;
  }

  /**
   * 跑一次有界固化：从游标位置消费最多 {@link MAX_EVENTS_PER_RUN} 条未固化事件。
   * @param sessionId 会话 id（抽取器按会话归属）。
   * @param events 全量事件（按时间序）。
   * @param signal 取消信号（中止即停，游标不动——下次从同位置续）。
   * @returns 本次固化消费的事件条数（0 = 已追平、不可用或失败）。
   */
  public async runOnce(
    sessionId: string,
    events: readonly SessionEvent[],
    signal?: AbortSignal | undefined,
  ): Promise<number> {
    const extractor = this.extractor;
    const storage = this.cursorStorage;
    if (extractor === undefined || storage === undefined) return 0;
    const cursor = await this.loadCursor(storage);
    const slice = events.slice(cursor, cursor + MemoryConsolidator.MAX_EVENTS_PER_RUN);
    if (slice.length === 0) return 0;
    if (signal?.aborted === true) return 0;
    try {
      await extractor.consolidate(slice, sessionId);
    } catch (error) {
      // fail-soft：蒸馏失败不推进游标（下次重试同段），但必须可观测。
      log.warn('memory.background_consolidate.failed', {
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      return 0;
    }
    const next = cursor + slice.length;
    await storage.save(String(next));
    log.info('memory.background_consolidate.done', { sessionId, consumed: slice.length, cursor: next });
    return slice.length;
  }

  /** 读游标（缺省/非法 0）。 */
  private async loadCursor(storage: { load(): Promise<string>; save(value: string): Promise<void> }): Promise<number> {
    const raw = await storage.load();
    const value = Number(raw);
    return Number.isSafeInteger(value) && value >= 0 ? value : 0;
  }
}
