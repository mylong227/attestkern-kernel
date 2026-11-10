import type { SessionEvent } from '../../contracts/ports/runtime/event.ts';
import type { RetrievalDoc, RetrievalPort, RetrievalRole } from '../../contracts/ports/retrieval.ts';
import { ErrorMessage } from '../util/errorMessage.ts';
import { log } from '../util/logger.ts';

/**
 * 会话事件的**检索索引**维护（从 `SessionRecorder` 拆出）。
 *
 * 会话记录器同时管「落盘 + 广播 + 检索索引」；其中检索索引是纯从事件派生的一侧：
 * 只关心哪些事件可索引、seq 单调、回卷时反注册。拆出后记录器只做「先写日志、再广播、
 * 最后交给索引器」，检索端口缺失/不支持删除时的 fail-soft 语义也集中在索引器。
 *
 * 不变量：索引内容 = 事件流内容；`seq` 只由可索引事件递增，回卷后按截断后事件重算。
 */
export class SessionRetrievalIndex {
  /** 已索引进检索端口的事件序号（仅内容事件递增，保证检索文档 seq 单调）。 */
  private seq = 0;

  /**
   * @param sessionId 会话 ID（告警留痕用）。
   * @param retrieval 检索端口；缺省时所有操作退化为 no-op。
   */
  public constructor(
    private readonly sessionId: string,
    private readonly retrieval?: RetrievalPort,
  ) {}

  /**
   * 索引一条刚落盘的事件（非内容事件跳过）。
   * @param event 会话事件。
   */
  public index(event: SessionEvent): void {
    if (this.retrieval === undefined) return;
    const doc = SessionRetrievalIndex.docOfEvent(event, this.seq);
    if (doc === undefined) return;
    this.seq += 1;
    this.retrieval.index(doc);
  }

  /**
   * 按当前事件流重算 seq（用于构造期回填与回卷后对齐）。
   * @param events 当前完整事件流。
   */
  public resetTo(events: readonly SessionEvent[]): void {
    this.seq = SessionRetrievalIndex.countIndexable(events);
  }

  /**
   * 反注册被回卷的事件。
   * @param dropped 被截断区间的事件（按原顺序）。
   * @param remaining 截断后的事件流（用于重算 seq）。
   */
  public rewind(dropped: readonly SessionEvent[], remaining: readonly SessionEvent[]): void {
    this.drop(dropped);
    this.resetTo(remaining);
  }

  /**
   * 从检索索引反注册被回卷文档。
   * @param dropped 被截断区间的事件。
   */
  private drop(dropped: readonly SessionEvent[]): void {
    if (this.retrieval === undefined || dropped.length === 0) return;
    const ids = dropped
      .filter((event) => SessionRetrievalIndex.docOfEvent(event, 0) !== undefined)
      .map((event) => event.id);
    if (ids.length === 0) return;
    if (this.retrieval.remove === undefined) {
      // fail-soft 但**不静默**：不能闭合就如实说，避免「已彻底回滚」被当成事实。
      log.warn('session.retrieval.rewind_unsupported', {
        sessionId: this.sessionId,
        staleDocs: ids.length,
        backend: this.retrieval.name,
      });
      return;
    }
    try {
      this.retrieval.remove(ids);
    } catch (error) {
      log.warn('session.retrieval.rewind_failed', {
        sessionId: this.sessionId,
        staleDocs: ids.length,
        error: ErrorMessage.of(error),
      });
    }
  }

  /**
   * 统计一段事件里可索引的条数。
   * @param events 事件序列。
   * @returns 可索引事件条数。
   */
  private static countIndexable(events: readonly SessionEvent[]): number {
    let count = 0;
    for (const event of events) {
      if (SessionRetrievalIndex.docOfEvent(event, count) !== undefined) {
        count += 1;
      }
    }
    return count;
  }

  /**
   * 事件 → 检索文档（不可检索返回 undefined）。
   * @param event 会话事件。
   * @param seq 检索序号。
   * @returns 检索文档或 undefined。
   */
  public static docOfEvent(event: SessionEvent, seq: number): RetrievalDoc | undefined {
    const payload = event.payload as Record<string, unknown>;
    let role: RetrievalRole | undefined;
    let text: string | undefined;
    switch (event.type) {
      case 'user':
      case 'assistant':
      case 'system':
        role = event.type;
        text = typeof payload['content'] === 'string' ? (payload['content'] as string) : undefined;
        break;
      case 'tool_result':
        role = 'tool';
        text =
          typeof payload['output'] === 'string'
            ? (payload['output'] as string)
            : typeof payload['error'] === 'string'
              ? (payload['error'] as string)
              : undefined;
        break;
      default:
        // reasoning / tool_call / todo / plan / question / turn_diff 不进入检索索引。
        return undefined;
    }
    if (role === undefined || text === undefined || text.trim() === '') {
      return undefined;
    }
    return { id: event.id, sessionId: event.sessionId, seq, role, text, ts: event.timestamp };
  }
}
