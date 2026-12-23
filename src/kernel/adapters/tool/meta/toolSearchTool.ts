import { TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import type { ToolCall } from '../../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolResult } from '../../../../contracts/ports/tool/tool/toolResult.ts';
import { ToolIndex } from '../../../context/api/retrieval.ts';
import type { ToolDiscoveryPort } from '../../../../contracts/ports/tool/toolDiscoveryPort.ts';
import { ToolTexts } from '../../../util/api/toolMessages.ts';

/** tool_search 默认返回工具数上限。 */
const DEFAULT_LIMIT = 5;

/**
 * @beta
 * 工具语义检索工具（#M1）：模型用自然语言查询最相关工具 schema，按需「装载」而非全量注入。
 * 命中结果同时登记进 `ToolDiscoveryPort`，使被延迟加载（deferred）的工具在后续回合对模型可见、可被调用。
 */
export class ToolSearchTool {
  /**
   * 工具定义：tool_search 工具的名称、描述与参数 schema。
   * 按自然语言检索最相关工具 schema；被延迟加载工具经本工具发现后后续回合可见、可调用。
   */
  public readonly definition: ToolDefinition = {
    name: TOOL_NAMES.toolSearch,
    description: ToolTexts.description(TOOL_NAMES.toolSearch),
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description:
            ToolTexts.parameter(TOOL_NAMES.toolSearch, 'query'),
        },
        limit: { type: 'number', description: ToolTexts.parameter(TOOL_NAMES.toolSearch, 'limit') },
      },
      required: ['query'],
    },
  };

  /**
   * @param index 工具语义索引（BM25 打分检索工具 schema）。
   * @param discovery 发现登记表：命中工具（含 deferred）登记后对后续回合可见。
   */
  public constructor(
    private readonly index: ToolIndex,
    private readonly discovery: ToolDiscoveryPort,
    /**
     * 工具全集提供者（2026-10-29，A2）：MCP 桥接/插件热加载发生在索引构建之后，
     * 没有这个缝，`tool_search` 永远搜不到后注册工具。每次调用按名字签名惰性重建。
     */
    private readonly toolsProvider?: (() => readonly ToolDefinition[]) | undefined,
  ) {}

  /** 上次建索引时的工具名签名（惰性重建判据）。 */
  private signature = '';

  /**
   * 若工具集变化则重建索引（名字升序签名；注册顺序变化也重建，保证可检索）。
   * @returns 无返回值。
   */
  private refreshIndex(): void {
    if (this.toolsProvider === undefined) return;
    const tools = this.toolsProvider();
    const signature = tools
      .map((tool) => tool.name)
      .sort()
      .join('\u0000');
    if (signature === this.signature) return;
    this.index.reindex(tools);
    this.signature = signature;
  }

  /** 执行检索并登记命中 schema 供后续回合装载。
   * @param call 工具调用（实参含 query，可选 limit）。
   * @param _context 工具上下文（本工具未使用，忽略）。
   * @returns 执行结果：JSON 文本含命中数与各工具（名称/描述/schema/是否 deferred）；query 为空返回失败。
   */
  public async handle(call: ToolCall, _context: ToolContext): Promise<ToolResult> {
    const query = String(call.arguments['query'] ?? '').trim();
    if (query === '') {
      return { callId: call.id, ok: false, error: `query 不能为空` };
    }
    const limit =
      typeof call.arguments['limit'] === 'number'
        ? Math.max(1, Math.floor(call.arguments['limit'] as number))
        : DEFAULT_LIMIT;
    this.refreshIndex();
    const hits = this.index.search(query, limit);
    this.discovery.add(hits);
    const payload = hits.map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
      deferred: tool.deferred === true,
    }));
    return {
      callId: call.id,
      ok: true,
      output: JSON.stringify({ count: hits.length, tools: payload }, null, 2),
    };
  }
}
