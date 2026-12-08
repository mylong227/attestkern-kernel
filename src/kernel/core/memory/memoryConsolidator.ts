import type { MemoryExtractorPort } from '../../../contracts/ports/memory/memoryExtractor.ts';
import type { SessionEvent } from '../../../contracts/ports/runtime/event.ts';
import { log } from '../../util/logger.ts';

/**
 * 空闲时后台记忆固化（R3）。
 *
 * 与回合末即时蒸馏（`TurnRunner.consolidateMemory`）**共用同一抽取器与游标**：
 * 抽取器 `consolidate` 内部按会话持有游标（`takeFresh` 只取增量），本类不再维护
 * 第二份游标——单次有界（显式切片事件条数上限）、可取消（abort 后下次续跑，
 * 未消费部分仍留游标之后）。跨进程持久化由 `MemoryExtractor` 实现的游标语义承担
 * （进程内 LRU；宿主如需跨重启续跑可注入同源实现）。
 */
export class MemoryConsolidator {
  /** 单次固化的事件条数上限（有界：空闲任务不得无限吞事件）。 */
  public static readonly MAX_EVENTS_PER_RUN = 500;

  /**
   * @param extractor 记忆蒸馏端口（与回合末蒸馏**同一实例**；游标与长期记忆落点由其内部持有）。
   */
  public constructor(private readonly extractor: MemoryExtractorPort | undefined) {}

  /** 本 consolidator 是否可用（抽取器在位）。 */
  public get available(): boolean {
    return this.extractor !== undefined;
  }

  /**
   * 跑一次有界固化：把**未固化尾部**（事件序倒取至多 {@link MAX_EVENTS_PER_RUN} 条，
   * 已被抽取器游标覆盖的增量段会被其内部去重/跳过）交给同一抽取器蒸馏。
   * @param sessionId 会话 id（抽取器按会话归属）。
   * @param events 全量事件（按时间序）。
   * @param signal 取消信号（中止即停；游标语义由抽取器承担——失败不吞事件）。
   * @returns 本次新增事实数（0 = 已追平、不可用或失败）。
   */
  public async runOnce(
    sessionId: string,
    events: readonly SessionEvent[],
    signal?: AbortSignal | undefined,
  ): Promise<number> {
    const extractor = this.extractor;
    if (extractor === undefined) return 0;
    if (events.length === 0) return 0;
    if (signal?.aborted === true) return 0;
    // 有界切片：只喂最近 MAX_EVENTS_PER_RUN 条（蒸馏器内部按游标取增量 + 阶段二去重，
    // 重叠喂入是安全的；跨会话游标由同一实例维护）。
    const slice = events.slice(-MemoryConsolidator.MAX_EVENTS_PER_RUN);
    try {
      return await extractor.consolidate(slice, sessionId);
    } catch (error) {
      // fail-soft：蒸馏失败不动游标（下次重试同段），但必须可观测。
      log.warn('memory.background_consolidate.failed', {
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      return 0;
    }
  }
}
