import { TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import type { ToolCall } from '../../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolResult } from '../../../../contracts/ports/tool/tool/toolResult.ts';
import type { PlanPort } from '../../../../contracts/ports/runtime/plan/planPort.ts';
import type { EventPort } from '../../../../contracts/ports/runtime/eventPort.ts';
import type { UserResponder } from '../../../../contracts/ports/runtime/userResponder/userResponder.ts';
import type { EventFactoryPort } from '../../../../contracts/ports/runtime/eventFactory/eventFactoryPort.ts';
import { ToolTexts } from '../../../util/api/toolMessages.ts';
import { toolResultTexts } from '../../../util/api/resultMessages.ts';
import { ResponderCancellation } from '../../user/api/cancellation.ts';

/**
 * @beta
 * `plan_present`：把计划呈现给用户并等待审批结论（approve/reject）。
 * 这是计划协作态的"出口"——批准前 ToolGate 拦截所有 mutating 工具。
 */
export class PlanPresentTool {
  /**
   * 工具定义：plan_present 工具的名称、描述与参数 schema。
   * 将当前计划呈现给用户审批，批准前 ToolGate 拦截所有 mutating 工具。
   */
  public readonly definition: ToolDefinition = {
    name: TOOL_NAMES.planPresent,
    description: ToolTexts.description(TOOL_NAMES.planPresent),
    parameters: { type: 'object', properties: {} },
  };

  public constructor(
    private readonly plan: PlanPort,
    private readonly responder: UserResponder,
    private readonly events: EventPort | undefined,
    private readonly eventFactory: EventFactoryPort,
  ) {}

  /**
   * 执行 plan_present：呈现计划、征求 approve/reject 并据答复推进计划态。
   * @param call 模型传入的工具调用（本工具无参数）。
   * @param ctx 工具执行上下文（取 sessionId 用于广播 plan 事件）。
   * @returns 批准则解除门禁；无计划或回答缺失返回 ok:false；驳回给出重新规划提示。
   */
  public async handle(call: ToolCall, ctx: ToolContext): Promise<ToolResult> {
    const current = this.plan.get(ctx.sessionId);
    if (current === null) {
      return {
        callId: call.id,
        ok: false,
        error: toolResultTexts.get(TOOL_NAMES.planPresent, 'noPlan'),
      };
    }
    this.plan.present(ctx.sessionId);
    this.events?.emit(this.eventFactory.plan(ctx.sessionId, this.plan.get(ctx.sessionId)));
    const answers = await ResponderCancellation.ask(
      this.responder,
      [
        {
          id: 'plan_decision',
          header: toolResultTexts.get(TOOL_NAMES.planPresent, 'header'),
          question: toolResultTexts.get(TOOL_NAMES.planPresent, 'question'),
          options: [
            {
              label: 'approve',
              description: toolResultTexts.get(TOOL_NAMES.planPresent, 'approveDescription'),
            },
            {
              label: 'reject',
              description: toolResultTexts.get(TOOL_NAMES.planPresent, 'rejectDescription'),
            },
          ],
        },
      ],
      {
        sessionId: ctx.sessionId,
        ...(ctx.signal !== undefined ? { signal: ctx.signal } : {}),
      },
    );
    const answer = answers[0];
    if (answer === undefined) {
      return {
        callId: call.id,
        ok: false,
        error: toolResultTexts.get(TOOL_NAMES.planPresent, 'answerMissing'),
      };
    }
    // 无人值守（`DefaultUserResponder` 等）返回**空 selected + 说明**：这不是「用户驳回」，
    // 而是「根本没拿到用户意见」。旧实现把它一律当成 reject 并 `plan.decide('reject')` ——
    // 在非 TTY 的 Web/serve/子代/eval 里，计划模式就此**永久锁死**（ToolGate 对写类工具恒拒），
    // 且回报文案还谎称「用户驳回了计划」（2026-09-26 审计 F6）。
    // 正确处置：不改计划状态、如实说明无法取得审批，让模型自行分支（改走 ask_user 或直接说明）。
    const decided = answer.selected.some((label) => label === 'approve' || label === 'reject');
    if (!decided) {
      return {
        callId: call.id,
        ok: false,
        error: toolResultTexts.get(TOOL_NAMES.planPresent, 'unattended'),
      };
    }
    const decision: 'approve' | 'reject' = answer.selected.includes('approve')
      ? 'approve'
      : 'reject';
    this.plan.decide(decision, ctx.sessionId);
    this.events?.emit(this.eventFactory.plan(ctx.sessionId, this.plan.get(ctx.sessionId)));
    return {
      callId: call.id,
      ok: true,
      output:
        decision === 'approve'
          ? toolResultTexts.get(TOOL_NAMES.planPresent, 'approved')
          : toolResultTexts.get(TOOL_NAMES.planPresent, 'rejected'),
    };
  }
}
