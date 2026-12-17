import { TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import { randomUUID } from 'node:crypto';
import type { ToolCall } from '../../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolResult } from '../../../../contracts/ports/tool/tool/toolResult.ts';
import type { LongTermMemoryPort } from '../../../../contracts/ports/memory/longTermMemory/longTermMemoryPort.ts';
import { MemoryValueSlot } from '../../memory/memoryValueSlot.ts';
import { ToolTexts } from '../../../util/toolTexts.ts';
import { Shape } from '../../../util/shapeGuard/shape.ts';

/**
 * 长期记忆写入工具（#S28）：模型显式沉淀一条跨会话持久的 durable fact
 * （用户偏好 / 项目约定 / 关键决策 / 环境事实 / 踩过的坑）。落盘存活，
 * 与 #M2 `memory_search`（内存会话检索）互补——后者查"刚才聊了啥"，本工具存"值得长期记得啥"。
 */
export class RememberTool {
  /**
   * 工具定义：remember 工具的名称、描述与参数 schema。
   * 把一条值得长期跨会话保留的 durable fact 写入长期记忆，进程重启后仍可经 recall 回忆。
   */
  public readonly definition: ToolDefinition = {
    name: TOOL_NAMES.remember,
    description: ToolTexts.description(TOOL_NAMES.remember),
    parameters: {
      type: 'object',
      properties: {
        fact: {
          type: 'string',
          description:
            ToolTexts.parameter(TOOL_NAMES.remember, 'fact'),
        },
        topic: {
          type: 'string',
          description: ToolTexts.parameter(TOOL_NAMES.remember, 'topic'),
        },
        importance: { type: 'number', description: ToolTexts.parameter(TOOL_NAMES.remember, 'importance') },
        validAt: { type: 'string', description: '事实开始生效的 ISO 时间；记录时间由内核填写' },
      },
      required: ['fact'],
    },
  };

  /**
   * @param memory 长期记忆端口（事实落盘与计数均经它）。
   */
  public constructor(
    private readonly memory: LongTermMemoryPort,
    private readonly scopeId?: string | undefined,
  ) {}

  /** 写入一条长期记忆事实。
   * @param call 工具调用（实参含 fact，可选 topic/importance）。
   * @param context 工具上下文（取 sessionId 记录事实来源会话）。
   * @returns 执行结果：JSON 文本含存储标志、事实 id 与当前总数；fact 为空返回失败。
   */
  public async handle(call: ToolCall, context: ToolContext): Promise<ToolResult> {
    const factText = String(call.arguments['fact'] ?? '').trim();
    if (factText === '') {
      return { callId: call.id, ok: false, error: `fact 不能为空` };
    }
    const topic =
      typeof call.arguments['topic'] === 'string' ? (call.arguments['topic'] as string) : undefined;
    const validAt = call.arguments['validAt'];
    if (!Shape.optional(Shape.isString)(validAt) || (validAt !== undefined && !Number.isFinite(Date.parse(validAt)))) return { callId: call.id, ok: false, error: 'validAt 必须为有效 ISO 时间' };
    const rawImportance =
      typeof call.arguments['importance'] === 'number' &&
      !Number.isNaN(call.arguments['importance'] as number)
        ? (call.arguments['importance'] as number)
        : 3;
    const importance = Math.min(5, Math.max(1, Math.round(rawImportance)));
    const existing = this.memory.all(this.scopeId);
    const normalized = MemoryValueSlot.normalize(factText);
    // 完全重复（归一化后逐字相同）：不新增，如实回 duplicate——旧实现无论是否真的落盘都回
    // `stored:true`，调用方（模型）从此以为更正已生效。
    const duplicate = existing.find(
      (entry) =>
        entry.expiresAt === undefined && MemoryValueSlot.normalize(entry.text) === normalized,
    );
    if (duplicate !== undefined) {
      return {
        callId: call.id,
        ok: true,
        output: JSON.stringify(
          {
            stored: false,
            duplicateOf: duplicate.id,
            id: duplicate.id,
            count: this.memory.count,
            note: `同内容事实已存在，未重复写入`,
          },
          null,
          2,
        ),
      };
    }
    // 值冲突（同槽位、不同取值）：先让旧值失效，再写新值。引擎侧也会做同一件事；
    // 更正写入走裸存储（共振场包装层已随隐喻栈删除，2026-11-04），两条装配都把更正落下去。
    const nowIso = new Date().toISOString();
    for (const entry of existing) {
      if (entry.expiresAt !== undefined) continue;
      if (MemoryValueSlot.conflicts(factText, entry.text)) {
        this.memory.update(entry.id, { expiresAt: nowIso });
      }
    }
    const fact = {
      id: randomUUID(),
      text: factText,
      topic,
      importance,
      createdAt: nowIso,
      sessionId: context.sessionId,
      source: 'tool' as const,
      recordedAt: nowIso,
      ...(this.scopeId !== undefined ? { scopeId: this.scopeId } : {}),
      ...(validAt === undefined ? {} : { validAt }),
    };
    this.memory.remember(fact);
    return {
      callId: call.id,
      ok: true,
      output: JSON.stringify({ stored: true, id: fact.id, count: this.memory.count }, null, 2),
    };
  }
}
