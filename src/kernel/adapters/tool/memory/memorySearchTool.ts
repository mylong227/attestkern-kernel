import { TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import type { ToolCall } from '../../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolResult } from '../../../../contracts/ports/tool/tool/toolResult.ts';
import type { RetrievalPort } from '../../../../contracts/ports/retrieval/retrievalPort.ts';
import type { RetrievalHit } from '../../../../contracts/ports/retrieval/retrievalHit.ts';
import type { StoragePort } from '../../../../contracts/ports/memory/storage/storagePort.ts';
import type { SessionEvent } from '../../../../contracts/ports/runtime/event/sessionEvent.ts';
import { SessionRetrievalIndex } from '../../../core/sessionRetrievalIndex.ts';
import { Bm25Index } from '../../../search/bm25Index.ts';
import { log } from '../../../util/logger.ts';
import { ErrorMessage } from '../../../util/errorMessage.ts';
import { RetrievalLimits } from '../../../util/retrievalLimits.ts';
import { ToolTexts } from '../../../util/toolTexts.ts';
import { RetrievalPoisoningGate } from '../../../retrieval/retrievalPoisoningGate.ts';

/** memory_search 默认返回片段数上限。 */
const DEFAULT_LIMIT = 5;

/**
 * @beta
 * 会话检索工具（#M2）：模型用自然语言在已发生的会话历史中检索相关片段，
 * 实现跨长对话的 recall，而无需把全部历史塞进上下文。命中经 `RetrievalPort` 返回。
 */
export class MemorySearchTool {
  /**
   * 工具定义：memory_search 工具的名称、描述与参数 schema。
   * 在已发生的会话历史中按自然语言检索相关片段，实现跨长对话的 recall。
   */
  public readonly definition: ToolDefinition = {
    name: TOOL_NAMES.memorySearch,
    description: ToolTexts.description(TOOL_NAMES.memorySearch),
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description:
            ToolTexts.parameter(TOOL_NAMES.memorySearch, 'query'),
        },
        limit: { type: 'number', description: ToolTexts.parameter(TOOL_NAMES.memorySearch, 'limit') },
        session: { type: 'string', description: ToolTexts.parameter(TOOL_NAMES.memorySearch, 'session') },
      },
      required: ['query'],
    },
  };

  /**
   * @param retrieval 会话历史检索端口（BM25 打分与命中片段均由它提供）。
   * @param storage 会话存档（可选；用于「索引已按预算淘汰」时的**指定会话回退检索**）。
   *   没有它时索引外溢/淘汰的旧历史无法被本工具召回（事件仍在存档里，可 replay）。
   */
  public constructor(
    private readonly retrieval: RetrievalPort,
    private readonly storage?: StoragePort | undefined,
  ) {}

  /** 执行检索并返回命中片段。
   * @param call 工具调用（实参含 query，可选 limit/session）。
   * @param _context 工具上下文（本工具未使用，忽略）。
   * @returns 执行结果：JSON 文本含命中数与各片段（会话/角色/文本/得分）；query 为空返回失败。
   */
  public async handle(call: ToolCall, _context: ToolContext): Promise<ToolResult> {
    const query = String(call.arguments['query'] ?? '').trim();
    if (query === '') {
      return { callId: call.id, ok: false, error: `query 不能为空` };
    }
    const limit = RetrievalLimits.clampK(call.arguments['limit'], DEFAULT_LIMIT);
    const session =
      typeof call.arguments['session'] === 'string'
        ? (call.arguments['session'] as string)
        : undefined;
    const hits = this.retrieval.search(query, limit, session);
    const merged = await this.augmentFromArchive(query, session, limit, hits);
    const verdicts = RetrievalPoisoningGate.screen(merged.map((hit) => ({
      id: hit.doc.id,
      text: hit.doc.text,
      ...(hit.doc.trust !== undefined ? { trust: hit.doc.trust } : {}),
      ...(hit.doc.expiresAt !== undefined ? { expiresAt: hit.doc.expiresAt } : {}),
      ...(hit.doc.tombstonedAt !== undefined ? { tombstonedAt: hit.doc.tombstonedAt } : {}),
    })));
    const safe = merged.filter((_hit, index) => verdicts[index]?.keep === true);
    const payload = safe.map((hit) => ({
      sessionId: hit.doc.sessionId,
      role: hit.doc.role,
      text: hit.doc.text,
      score: hit.score,
    }));
    return {
      callId: call.id,
      ok: true,
      output: JSON.stringify({ count: safe.length, results: payload }, null, 2),
    };
  }

  /**
   * 存档回退检索：索引按预算淘汰后仍能从存档找回旧历史（指定会话或全局）。
   *
   * - 指定 `session`：只扫该会话存档；
   * - 未指定且 `storage.listSessions` 可用：逐会话扫描（**不跳过任何会话**），
   *   因此索引淘汰过的跨会话历史也不会被静默漏掉；
   * - 结果与索引命中按 id 去重，索引命中优先；按查询词覆盖度粗排（只用于补齐漏召回）。
   * @param query 查询文本。
   * @param session 目标会话（undefined = 全局）。
   * @param limit 总条数上限。
   * @param indexed 索引已返回的命中。
   * @returns 合并后的命中（索引命中优先）。
   */
  private async augmentFromArchive(
    query: string,
    session: string | undefined,
    limit: number,
    indexed: readonly RetrievalHit[],
  ): Promise<readonly RetrievalHit[]> {
    const storage = this.storage;
    if (storage === undefined || indexed.length >= limit) return indexed;
    const terms = new Set(Bm25Index.tokenize(query.toLowerCase()));
    if (terms.size === 0) return indexed;
    const seen = new Set(indexed.map((hit) => hit.doc.id));
    const best: RetrievalHit[] = [];
    const consider = (doc: RetrievalHit['doc'], score: number): void => {
      if (seen.has(doc.id)) return;
      seen.add(doc.id);
      best.push({ doc, score });
      if (best.length > limit * 4) {
        best.sort((left, right) => right.score - left.score || right.doc.seq - left.doc.seq);
        best.length = limit;
      }
    };
    const scan = (events: readonly SessionEvent[]): void => {
      for (const doc of SessionRetrievalIndex.documentsOf(events)) {
        const text = doc.text.toLowerCase();
        let matched = 0;
        for (const term of terms) {
          if (text.includes(term)) matched += 1;
        }
        if (matched === 0) continue;
        consider(doc, matched / terms.size);
      }
    };

    const ids =
      session !== undefined
        ? [session]
        : storage.listSessions === undefined
          ? []
          : await storage.listSessions();
    for (const id of ids) {
      let events;
      try {
        events = await storage.load(id);
      } catch (error) {
        log.warn('memorySearch.storage_fallback.failed', {
          sessionId: id,
          error: ErrorMessage.of(error),
        });
        continue;
      }
      scan(events);
    }
    best.sort((left, right) => right.score - left.score || right.doc.seq - left.doc.seq);
    return [...indexed, ...best.slice(0, Math.max(0, limit - indexed.length))];
  }
}
