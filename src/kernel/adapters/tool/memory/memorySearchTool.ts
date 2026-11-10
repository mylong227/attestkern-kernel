import { TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import type {
  ToolCall,
  ToolContext,
  ToolDefinition,
  ToolResult,
} from '../../../../contracts/ports/tool/tool.ts';
import type { RetrievalPort, RetrievalHit } from '../../../../contracts/ports/retrieval.ts';
import type { StoragePort } from '../../../../contracts/ports/memory/storage.ts';
import { SessionRetrievalIndex } from '../../../core/sessionRetrievalIndex.ts';
import { Bm25Index } from '../../../search/bm25Index.ts';
import { log } from '../../../util/logger.ts';
import { ErrorMessage } from '../../../util/errorMessage.ts';
import { RetrievalLimits } from '../../../util/retrievalLimits.ts';
import { ToolTexts } from '../../../util/toolTexts.ts';
import { KernelTexts } from '../../../util/kernelTexts.ts';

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
      return { callId: call.id, ok: false, error: KernelTexts.get('memorySearchTool.handle.error.1') };
    }
    const limit = RetrievalLimits.clampK(call.arguments['limit'], DEFAULT_LIMIT);
    const session =
      typeof call.arguments['session'] === 'string'
        ? (call.arguments['session'] as string)
        : undefined;
    const hits = this.retrieval.search(query, limit, session);
    const merged =
      session !== undefined && hits.length < limit && this.storage !== undefined
        ? await this.withStorageFallback(query, session, limit, hits)
        : hits;
    const payload = merged.map((hit) => ({
      sessionId: hit.doc.sessionId,
      role: hit.doc.role,
      text: hit.doc.text,
      score: hit.score,
    }));
    return {
      callId: call.id,
      ok: true,
      output: JSON.stringify({ count: merged.length, results: payload }, null, 2),
    };
  }

  /**
   * 指定会话的存档回退检索：索引按预算淘汰后仍能从存档找回旧历史。
   *
   * 只在「显式给了 session 且索引命中不足」时执行；按查询词覆盖度粗排（与 BM25 的
   * 打分口径不同，只用于补齐漏召回，命中会在结果里与索引命中合并去重）。
   * @param query 查询文本。
   * @param sessionId 目标会话。
   * @param limit 总条数上限。
   * @param indexed 索引已返回的命中。
   * @returns 合并后的命中（索引命中优先）。
   */
  private async withStorageFallback(
    query: string,
    sessionId: string,
    limit: number,
    indexed: readonly RetrievalHit[],
  ): Promise<readonly RetrievalHit[]> {
    let events;
    try {
      events = await this.storage!.load(sessionId);
    } catch (error) {
      log.warn('memorySearch.storage_fallback.failed', {
        sessionId,
        error: ErrorMessage.of(error),
      });
      return indexed;
    }
    const terms = new Set(Bm25Index.tokenize(query.toLowerCase()));
    if (terms.size === 0) return indexed;
    const seen = new Set(indexed.map((hit) => hit.doc.id));
    const extra: RetrievalHit[] = [];
    for (let index = 0; index < events.length; index += 1) {
      const event = events[index];
      if (event === undefined) continue;
      const doc = SessionRetrievalIndex.docOfEvent(event, index);
      if (doc === undefined || seen.has(doc.id)) continue;
      const text = doc.text.toLowerCase();
      let matched = 0;
      for (const term of terms) {
        if (text.includes(term)) matched += 1;
      }
      if (matched === 0) continue;
      extra.push({ doc, score: matched / terms.size });
    }
    extra.sort((left, right) => right.score - left.score || right.doc.seq - left.doc.seq);
    return [...indexed, ...extra.slice(0, Math.max(0, limit - indexed.length))];
  }
}
