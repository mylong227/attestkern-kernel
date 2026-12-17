import { TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import type { ToolCall } from '../../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolResult } from '../../../../contracts/ports/tool/tool/toolResult.ts';
import type { LongTermMemoryPort } from '../../../../contracts/ports/memory/longTermMemory/longTermMemoryPort.ts';
import { RetrievalLimits } from '../../../util/retrievalLimits.ts';
import { MemoryGovernance } from '../../memory/memoryGovernance.ts';
import { ToolTexts } from '../../../util/toolTexts.ts';
import { Shape } from '../../../util/shapeGuard/shape.ts';
import { RetrievalPoisoningGate } from '../../../retrieval/retrievalPoisoningGate.ts';

/** 默认召回条数。 */
const DEFAULT_RECALL_LIMIT = 5;

/**
 * 长期记忆召回工具（#S28）：用自然语言从跨会话持久事实中检索 top-k，
 * 使模型在新会话里"想起"此前的偏好/约定/决策/坑。
 */
export class RecallTool {
  private static readonly pointShape = Shape.objectOf({ asOf: Shape.optional(Shape.isString), knownAt: Shape.optional(Shape.isString) });
  /**
   * 工具定义：recall 工具的名称、描述与参数 schema。
   * 从长期记忆（跨会话持久事实）按自然语言召回条目，用于新会话对齐既有约定。
   */
  public readonly definition: ToolDefinition = {
    name: TOOL_NAMES.recall,
    description: ToolTexts.description(TOOL_NAMES.recall),
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description:
            ToolTexts.parameter(TOOL_NAMES.recall, 'query'),
        },
        limit: { type: 'number', description: ToolTexts.parameter(TOOL_NAMES.recall, 'limit') },
        asOf: { type: 'string', description: '事实有效时点（ISO 时间）；省略时查询当前记忆' },
        knownAt: { type: 'string', description: '内核认知时点（ISO 时间）；默认与 asOf 相同' },
      },
      required: ['query'],
    },
  };

  /**
   * @param memory 长期记忆端口（召回与打分/衰减由它负责）。
   */
  public constructor(
    private readonly memory: LongTermMemoryPort,
    private readonly scopeId?: string | undefined,
  ) {
    this.scopeId = MemoryGovernance.scope(scopeId);
  }

  /** 召回相关长期记忆事实。
   * @param call 工具调用（实参含 query，可选 limit）。
   * @param _context 工具上下文（本工具未使用，忽略）。
   * @returns 执行结果：JSON 文本含命中数与各事实（主题/文本/重要度）；query 为空返回失败。
   */
  public async handle(call: ToolCall, _context: ToolContext): Promise<ToolResult> {
    const query = String(call.arguments['query'] ?? '').trim();
    if (query === '') {
      return { callId: call.id, ok: false, error: `query 不能为空` };
    }
    const limit = RetrievalLimits.clampK(call.arguments['limit'], DEFAULT_RECALL_LIMIT);
    if (!RecallTool.pointShape(call.arguments)) return { callId: call.id, ok: false, error: 'asOf/knownAt 必须为 ISO 时间字符串' };
    const { asOf, knownAt } = call.arguments;
    if ((asOf !== undefined && !Number.isFinite(Date.parse(asOf))) || (knownAt !== undefined && !Number.isFinite(Date.parse(knownAt))) || (knownAt !== undefined && asOf === undefined)) return { callId: call.id, ok: false, error: 'asOf/knownAt 必须为有效 ISO 时间，knownAt 需要 asOf' };
    if (asOf !== undefined && this.memory.recallAt === undefined) return { callId: call.id, ok: false, error: '长期记忆端口不支持时点查询' };
    const at = asOf === undefined ? Date.now() : Date.parse(asOf);
    const candidates = asOf === undefined
      ? this.memory.recall(query, limit, this.scopeId)
      : this.memory.recallAt?.(
          query,
          limit,
          { asOfMs: Date.parse(asOf), knowledgeMs: Date.parse(knownAt ?? asOf) },
          this.scopeId,
        ) ?? [];
    const hits = MemoryGovernance.scoped(candidates, this.scopeId);
    const verdicts = RetrievalPoisoningGate.screen(
      hits.map((fact) => ({
        id: fact.id,
        text: fact.text,
        ...(fact.trust !== undefined ? { trust: fact.trust } : {}),
        ...(fact.expiresAt !== undefined ? { expiresAt: fact.expiresAt } : {}),
        ...(fact.tombstonedAt !== undefined && !(asOf !== undefined && Date.parse(fact.tombstonedAt) > at)
          ? { tombstonedAt: fact.tombstonedAt } : {}),
      })),
      { tier: 'memory', rejectUntrusted: false },
      at,
    );
    const safe = hits.filter((_fact, index) => verdicts[index]?.keep === true);
    const payload = safe.map((fact) => ({
      topic: fact.topic,
      text: fact.text,
      importance: fact.importance,
      // 2026-10-28：不能把 trust 丢掉——`ToolOutputTrust` 把 recall 输出按最严 harness 档处理，
      // 但模型自己看不到「这条记忆来自未验证的工具输出」，等于把风险信号在最后一米抹掉。
      ...(fact.trust !== undefined ? { trust: fact.trust } : {}),
      ...(fact.expiresAt !== undefined ? { expiresAt: fact.expiresAt } : {}),
    }));
    return {
      callId: call.id,
      ok: true,
      output: JSON.stringify({ count: safe.length, results: payload }, null, 2),
    };
  }
}
