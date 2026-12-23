import { TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import type { ToolCall } from '../../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolResult } from '../../../../contracts/ports/tool/tool/toolResult.ts';
import type { PlanPort } from '../../../../contracts/ports/runtime/plan/planPort.ts';
import { ToolTexts } from '../../../util/api/toolMessages.ts';

/**
 * @beta
 * `plan_read`：读取当前计划态快照。
 */
export class PlanReadTool {
  /**
   * 工具定义：plan_read 工具的名称、描述与参数 schema。
   * 读取当前计划草稿与审批状态快照。
   */
  public readonly definition: ToolDefinition = {
    name: TOOL_NAMES.planRead,
    description: ToolTexts.description(TOOL_NAMES.planRead),
    parameters: { type: 'object', properties: {} },
  };

  public constructor(private readonly plan: PlanPort) {}

  /**
   * 执行 plan_read：返回当前计划态快照。
   * @param call 模型传入的工具调用（本工具无参数）。
   * @param ctx 工具执行上下文（取 sessionId 隔离计划态）。
   * @returns 尚未起草返回提示文本；否则返回计划 JSON（始终 ok:true）。
   */
  public async handle(call: ToolCall, ctx: ToolContext): Promise<ToolResult> {
    const state = this.plan.get(ctx.sessionId);
    if (state === null) {
      return { callId: call.id, ok: true, output: `(尚无计划)` };
    }
    return { callId: call.id, ok: true, output: JSON.stringify(state) };
  }
}
