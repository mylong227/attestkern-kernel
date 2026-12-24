import { TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import type { ToolCall } from '../../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolResult } from '../../../../contracts/ports/tool/tool/toolResult.ts';
import type { EventPort } from '../../../../contracts/ports/runtime/eventPort.ts';
import type { EventFactoryPort } from '../../../../contracts/ports/runtime/eventFactory/eventFactoryPort.ts';
import type { AskOption } from '../../../../contracts/ports/runtime/userResponder/askOption.ts';
import type { AskQuestion } from '../../../../contracts/ports/runtime/userResponder/askQuestion.ts';
import type { UserResponder } from '../../../../contracts/ports/runtime/userResponder/userResponder.ts';
import { ResponderCancellation } from '../../user/api/cancellation.ts';
import { ApprovalTimeout, AgentResumeGate } from '../../../core/api/approval.ts';
import { Shape } from '../../../../foundation/shape/shape.ts';
import { ENV } from '../../../../contracts/ports/config/envName.ts';
import { adapterEnvironment } from '../../../config/api/adapterEnvironment.ts';
import { ToolTexts } from '../../../util/api/toolMessages.ts';

/**
 * @beta
 * `ask_user`：向用户抛出结构化问题并暂停，等回答后作为工具结果喂回循环。
 * `会话内提问`（工具名 `ask_user_question`）。
 *
 * 回答经 {@link UserResponder} 端口获取——TTY 走 ConsoleUserResponder，无人值守
 * 走 DefaultUserResponder（fail-soft 返回空选择），测试/前端可注入自定义实现。
 */
export class AskUserTool {
  private readonly suspendByDefault = adapterEnvironment.raw(ENV.approvalSuspend) === '1';

  /**
   * 工具定义：ask_user 工具的名称、描述与参数 schema。
   * 让模型向用户抛出结构化单选/多选/开放问题，等回答后回灌循环。
   */
  public readonly definition: ToolDefinition = {
    name: TOOL_NAMES.askUser,
    description: ToolTexts.description(TOOL_NAMES.askUser),
    parameters: {
      type: 'object',
      properties: {
        questions: {
          type: 'array',
          description: ToolTexts.parameter(TOOL_NAMES.askUser, 'questions'),
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: ToolTexts.parameter(TOOL_NAMES.askUser, 'questions.items.id') },
              question: { type: 'string', description: ToolTexts.parameter(TOOL_NAMES.askUser, 'questions.items.question') },
              header: { type: 'string', description: ToolTexts.parameter(TOOL_NAMES.askUser, 'questions.items.header') },
              options: {
                type: 'array',
                description: ToolTexts.parameter(TOOL_NAMES.askUser, 'questions.items.options'),
                items: {
                  type: 'object',
                  properties: {
                    label: { type: 'string' },
                    description: { type: 'string' },
                  },
                },
              },
              multi_select: { type: 'boolean', description: ToolTexts.parameter(TOOL_NAMES.askUser, 'questions.items.multi_select') },
            },
          },
        },
      },
      required: ['questions'],
    },
  };

  public constructor(
    private readonly responder: UserResponder,
    private readonly events: EventPort | undefined,
    private readonly eventFactory: EventFactoryPort,
  ) {}

  /**
   * 执行 ask_user 工具调用：校验 questions、经 UserResponder 取回答并广播 question 事件。
   * @param call 模型传入的工具调用（含 questions 数组）。
   * @param ctx 工具执行上下文（取 sessionId 用于事件广播）。
   * @returns 成功时 output 为答案 JSON；questions 非数组或为空时返回 ok:false。
   */
  public async handle(call: ToolCall, ctx: ToolContext): Promise<ToolResult> {
    const response = AgentResumeGate.takeResponse(ctx.sessionId, call.id);
    if (response !== undefined) {
      const valid = Shape.arrayOf(Shape.objectOf({ id: Shape.isString, selected: Shape.arrayOf(Shape.isString), custom: Shape.optional(Shape.isString) }));
      if (!valid(response.answers)) return { callId: call.id, ok: false, error: 'question-response-invalid' };
      const answers = response.answers.map((answer) => ({ id: answer.id, selected: answer.selected, ...(answer.custom === undefined ? {} : { custom: answer.custom }) }));
      await this.responder.complete?.(answers, { sessionId: ctx.sessionId }, response.token);
      return { callId: call.id, ok: true, output: JSON.stringify({ answers: response.answers }) };
    }
    const raw = call.arguments['questions'];
    if (!Array.isArray(raw) || raw.length === 0) {
      return { callId: call.id, ok: false, error: `questions 必须是非空数组` };
    }
    const questions: AskQuestion[] = raw.map((entry, i) => {
      const e = entry as Record<string, unknown>;
      const id = typeof e['id'] === 'string' ? (e['id'] as string) : `q${i}`;
      const question = typeof e['question'] === 'string' ? (e['question'] as string) : '';
      const q: {
        id: string;
        question: string;
        header?: string;
        options?: AskOption[];
        multiSelect?: boolean;
      } = {
        id,
        question,
      };
      if (typeof e['header'] === 'string') {
        q.header = e['header'] as string;
      }
      if (Array.isArray(e['options'])) {
        q.options = (e['options'] as Record<string, unknown>[]).map((o) => {
          const label = String(o['label'] ?? '');
          return typeof o['description'] === 'string'
            ? { label, description: o['description'] as string }
            : { label };
        });
      }
      if (typeof e['multi_select'] === 'boolean') {
        q.multiSelect = e['multi_select'] as boolean;
      }
      return q as AskQuestion;
    });
    // P2-3（审查修复）：提问事件移到 ask 建立之后——R17 能力门抛错时不再产生
    // 一个从未向客户端发出的幽灵提问（事件流/UI 不再显示等不到回答的题）。
    // 显式上下文优先；独立调用只回退到构造时的挂起策略。
    const scoped = adapterEnvironment.scopedValue(ENV.approvalSuspend);
    const suspendOnNoResponse = ctx.approvalSuspend ?? (scoped === undefined ? this.suspendByDefault : scoped === '1');
    const answers = await ApprovalTimeout.decision(ResponderCancellation.ask(this.responder, questions, {
      sessionId: ctx.sessionId,
      ...(ctx.signal !== undefined ? { signal: ctx.signal } : {}),
    }), { ms: suspendOnNoResponse ? ApprovalTimeout.DEFAULT_MS : 0, onTimeout: () => {
      this.responder.cancelPending?.(ctx.sessionId);
      ApprovalTimeout.suspend({ sessionId: ctx.sessionId, callId: call.id, toolName: call.name, target: questions[0]?.id ?? call.id, args: call.arguments }, 'question');
      return [];
    } }, []);
    this.events?.emit(this.eventFactory.question(ctx.sessionId, questions));
    return {
      callId: call.id,
      ok: true,
      output: JSON.stringify({ answers }),
    };
  }
}
