import type { MemoryExtractorPort } from '../../../contracts/ports/memory/memoryExtractor/memoryExtractorPort.ts';
import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import type { HostLogger } from '../../../contracts/ports/host/hostLogger.ts';
import { EffectExecutor } from '../effects/effectExecutor.ts';

/** 回合间增量记忆固化：复用抽取游标，先经 EffectExecutor，再记录效果事件。 */
export class MemoryConsolidator {
  /** 单次固化的事件条数上限（有界：空闲任务不得无限吞事件）。 */
  public static readonly MAX_EVENTS_PER_RUN = 500;

  /**
   * @param extractor 记忆蒸馏端口（与回合末蒸馏**同一实例**；游标与长期记忆落点由其内部持有）。
   */
  public constructor(private readonly extractor: MemoryExtractorPort | undefined, private readonly options: {
    readonly effects?: Pick<EffectExecutor, 'writeFiles'>;
    readonly target?: string;
    readonly diagnostics?: Pick<HostLogger, 'warn' | 'info'> | undefined;
    readonly onEvent?: (record: Readonly<Record<string, unknown>>) => void;
  } = {}) {}

  /** 本 consolidator 是否可用（抽取器在位）。 */
  public get available(): boolean {
    return this.extractor !== undefined;
  }

  /** 有界固化，单次增量由同一抽取游标限制至 500 条。@returns 新增事实数，失败返回 0。 */
  public async runOnce(
    sessionId: string,
    events: readonly SessionEvent[],
    signal?: AbortSignal | undefined,
  ): Promise<number> {
    const extractor = this.extractor;
    if (extractor === undefined) return 0;
    if (events.length === 0) return 0;
    if (signal?.aborted === true) return 0;
    try {
      const effects = this.options.effects ?? new EffectExecutor({}, this.options.diagnostics);
      const targets = this.options.target === undefined ? extractor.writeTargets ?? [] : [this.options.target];
      const added = await effects.writeFiles(targets, 'memory-consolidation', () =>
        extractor.consolidate(events, sessionId, { maxEvents: MemoryConsolidator.MAX_EVENTS_PER_RUN, signal }), sessionId);
      this.options.onEvent?.({ kind: 'memory-consolidation', added, outcome: 'success' });
      return added;
    } catch (error) {
      this.options.onEvent?.({ kind: 'memory-consolidation', outcome: 'failed' });
      // fail-soft：蒸馏失败不动游标（下次重试同段），但必须可观测。
      this.options.diagnostics?.warn('memory.background_consolidate.failed', {
        sessionId,
        error: error instanceof Error ? error.message : String(error),
      });
      return 0;
    }
  }
}
