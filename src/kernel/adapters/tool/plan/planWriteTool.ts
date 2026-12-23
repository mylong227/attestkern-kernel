import { TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import type { ToolCall } from '../../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolResult } from '../../../../contracts/ports/tool/tool/toolResult.ts';
import type { PlanDraft } from '../../../../contracts/ports/runtime/plan/planDraft.ts';
import type { PlanPort } from '../../../../contracts/ports/runtime/plan/planPort.ts';
import type { PlanStep } from '../../../../contracts/ports/runtime/plan/planStep.ts';
import type { EventPort } from '../../../../contracts/ports/runtime/eventPort.ts';
import type { EventFactoryPort } from '../../../../contracts/ports/runtime/eventFactory/eventFactoryPort.ts';
import { ToolTexts } from '../../../util/api/toolMessages.ts';

/**
 * @beta
 * `plan_write`：写入/更新计划草稿（重新起草回到 drafting，需再次呈现审批）。
 * `计划态（批准前拦截写类工具）`。
 */
export class PlanWriteTool {
  /**
   * 工具定义：plan_write 工具的名称、描述与参数 schema。
   * 计划模式下全量替换草稿，起草完成后须经 plan_present 审批方可执行写类工具。
   */
  public readonly definition: ToolDefinition = {
    name: TOOL_NAMES.planWrite,
    description: ToolTexts.description(TOOL_NAMES.planWrite),
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: ToolTexts.parameter(TOOL_NAMES.planWrite, 'title') },
        steps: {
          type: 'array',
          description: ToolTexts.parameter(TOOL_NAMES.planWrite, 'steps'),
          items: {
            type: 'object',
            properties: {
              description: { type: 'string', description: ToolTexts.parameter(TOOL_NAMES.planWrite, 'steps.items.description') },
              status: { type: 'string', description: ToolTexts.parameter(TOOL_NAMES.planWrite, 'steps.items.status') },
            },
          },
        },
      },
      required: ['steps'],
    },
  };

  public constructor(
    private readonly plan: PlanPort,
    private readonly events: EventPort | undefined,
    private readonly eventFactory: EventFactoryPort,
  ) {}

  /**
   * 执行 plan_write：校验并写入有序步骤，广播 plan 事件，回到 drafting 态。
   * @param call 模型传入的工具调用（含 steps 与可选 title）。
   * @param ctx 工具执行上下文（取 sessionId 用于广播 plan 事件）。
   * @returns steps 非数组/空或描述为空时报错；成功返回起草步数与状态提示。
   */
  public async handle(call: ToolCall, ctx: ToolContext): Promise<ToolResult> {
    const raw = call.arguments['steps'];
    if (!Array.isArray(raw) || raw.length === 0) {
      return { callId: call.id, ok: false, error: `steps 必须是非空数组` };
    }
    const steps: PlanStep[] = [];
    for (let i = 0; i < raw.length; i += 1) {
      const e = raw[i] as Record<string, unknown>;
      const description = typeof e['description'] === 'string' ? (e['description'] as string).trim() : '';
      if (description.length === 0) {
        return { callId: call.id, ok: false, error: `steps[${String(i)}].description 不能为空` };
      }
      const step: PlanStep =
        e['status'] === 'done' || e['status'] === 'pending'
          ? { description, status: e['status'] }
          : { description };
      steps.push(step);
    }
    const draft: PlanDraft =
      typeof call.arguments['title'] === 'string'
        ? { title: call.arguments['title'] as string, steps }
        : { steps };
    this.plan.write(draft, ctx.sessionId);
    const state = this.plan.get(ctx.sessionId);
    this.events?.emit(this.eventFactory.plan(ctx.sessionId, state));
    // 如实回报**实际**状态（2026-09-26 审计 F14）：步骤集合未变时已批准的计划会保持 approved
    // （否则「汇报进度」这一步会把写类工具重新锁死），此时不该再谎称「状态 drafting」。
    const status = state?.status ?? 'drafting';
    const hint =
      status === 'approved'
        ? `计划已批准且步骤未变，保持批准态（可直接继续执行；改步骤集合才需要重新呈现审批）。`
        : `用 plan_present 呈现审批。`;
    return {
      callId: call.id,
      ok: true,
      output: `计划已起草（${String(steps.length)} 步，状态 ${String(status)}）；${String(hint)}`,
    };
  }
}
