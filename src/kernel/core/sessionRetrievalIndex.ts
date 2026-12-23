import type { SessionEvent } from '../../contracts/ports/runtime/event/sessionEvent.ts';
import type { RetrievalDoc } from '../../contracts/ports/retrieval/retrievalDoc.ts';
import type { RetrievalPort } from '../../contracts/ports/retrieval/retrievalPort.ts';
import type { RetrievalRole } from '../../contracts/ports/retrieval/retrievalRole.ts';
import { ErrorMessage } from '../../foundation/errorMessage.ts';
import type { HostLogger } from '../../contracts/ports/host/hostLogger.ts';
import { ContextualPrefixBuilder } from '../../foundation/contextualPrefixBuilder.ts';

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
  /** callId → 工具名（R9 contextual indexing：tool_result 文本入索引时补上下文前缀）。 */
  private readonly toolNamesByCall = new Map<string, string>();

  /**
   * @param sessionId 会话 ID（告警留痕用）。
   * @param retrieval 检索端口；缺省时所有操作退化为 no-op。
   */
  public constructor(
    private readonly sessionId: string,
    private readonly retrieval?: RetrievalPort,
    private readonly diagnostics?: Pick<HostLogger, 'warn'>,
  ) {}

  /**
   * 索引一条刚落盘的事件（非内容事件跳过）。
   *
   * R9 contextual indexing：tool_call 事件先登记 callId→工具名；tool_result 文本
   * 入索引时带上 `[tool:<name>]` 上下文前缀——裸的文件内容/命令输出缺少「这是哪次
   * 调用的产物」语境，检索命中率低（Anthropic contextual retrieval 的会话内版本：
   * chunk 先补上下文再入索引）。user/assistant/system 的角色字段已承载语境，不加前缀
   * （保持既有检索行为逐位不变）。
   * @param event 会话事件。
   */
  public index(event: SessionEvent): void {
    if (this.retrieval === undefined) return;
    const doc = SessionRetrievalIndex.contextualEvent(event, this.seq, this.toolNamesByCall);
    if (doc === undefined) return;
    this.seq += 1;
    this.retrieval.index(doc);
  }

  /** 存档重建与在线索引共用上下文前缀，避免索引淘汰后丢失检索语境。 */
  public static documentsOf(events: readonly SessionEvent[]): readonly RetrievalDoc[] {
    const calls = new Map<string, string>(); const docs: RetrievalDoc[] = [];
    for (const event of events) {
      const doc = SessionRetrievalIndex.contextualEvent(event, docs.length, calls);
      if (doc !== undefined) docs.push(doc);
    }
    return docs;
  }

  private static contextualEvent(event: SessionEvent, seq: number, calls: Map<string, string>): RetrievalDoc | undefined {
    if (event.type === 'tool_call') {
      const payload = event.payload as Record<string, unknown>;
      const callId = payload['callId'];
      const name = payload['name'];
      if (typeof callId === 'string' && typeof name === 'string') {
        calls.set(callId, name);
      }
      return;
    }
    const doc = SessionRetrievalIndex.docOfEvent(event, seq);
    if (doc === undefined) return;
    return SessionRetrievalIndex.contextualDocOf(doc, event, calls);
  }

  /**
   * 按当前事件流重算 seq（用于构造期回填与回卷后对齐）。
   * @param events 当前完整事件流。
   */
  public resetTo(events: readonly SessionEvent[]): void {
    this.seq = SessionRetrievalIndex.countIndexable(events);
    this.toolNamesByCall.clear();
    for (const event of events) SessionRetrievalIndex.contextualEvent(event, 0, this.toolNamesByCall);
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
      this.diagnostics?.warn('session.retrieval.rewind_unsupported', {
        sessionId: this.sessionId,
        staleDocs: ids.length,
        backend: this.retrieval.name,
      });
      return;
    }
    try {
      this.retrieval.remove(ids);
    } catch (error) {
      this.diagnostics?.warn('session.retrieval.rewind_failed', {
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

  /**
   * R9 contextual indexing：给 tool_result 文档补调用语境前缀（其余角色原样）。
   * 前缀参加 BM25 分词，检索「哪个工具的输出」能直接命中；原文其余部分不动。
   * 关联键是 **tool_result 事件的 `payload.callId`**（与 tool_call 事件的登记键一致），
   * 不是事件 id——doc.id 是事件 id，直接拿它查登记表永远 miss。
   * @param doc 基础检索文档。
   * @param event 来源事件（读 `payload.callId`）。
   * @param toolNamesByCall callId→工具名登记表。
   * @returns 补语境后的文档；非 tool 角色或未登记 callId 时原样返回。
   */
  private static contextualDocOf(
    doc: RetrievalDoc,
    event: SessionEvent,
    toolNamesByCall: ReadonlyMap<string, string>,
  ): RetrievalDoc {
    const prefix = ContextualPrefixBuilder.build(doc);
    if (doc.role !== 'tool') {
      return { ...doc, text: `${prefix}${doc.text}` };
    }
    const callId = (event.payload as Record<string, unknown>)['callId'];
    const toolName = typeof callId === 'string' ? toolNamesByCall.get(callId) : undefined;
    return {
      ...doc,
      text: toolName === undefined ? `${prefix}${doc.text}` : `${prefix}[tool:${toolName}] ${doc.text}`,
    };
  }
}
