import { TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import type {
  ToolCall,
  ToolContext,
  ToolDefinition,
  ToolResult,
} from '../../../../contracts/ports/tool/tool.ts';
import type { RetrievalPort } from '../../../../contracts/ports/retrieval.ts';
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
   */
  public constructor(private readonly retrieval: RetrievalPort) {}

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
    const payload = hits.map((hit) => ({
      sessionId: hit.doc.sessionId,
      role: hit.doc.role,
      text: hit.doc.text,
      score: hit.score,
    }));
    return {
      callId: call.id,
      ok: true,
      output: JSON.stringify({ count: hits.length, results: payload }, null, 2),
    };
  }
}
