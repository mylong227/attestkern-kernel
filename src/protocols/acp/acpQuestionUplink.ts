import type { AskAnswer } from '../../contracts/ports/runtime/userResponder/askAnswer.ts';
import type { AskContext } from '../../contracts/ports/runtime/userResponder/askContext.ts';
import type { AskOption } from '../../contracts/ports/runtime/userResponder/askOption.ts';
import type { AskQuestion } from '../../contracts/ports/runtime/userResponder/askQuestion.ts';
import type { UserResponder } from '../../contracts/ports/runtime/userResponder/userResponder.ts';
import { TOOL_NAMES } from '../../contracts/ports/tool/toolNames.ts';
import type {
AcpElicitationRequest,
AcpElicitationResponse,
AcpPermissionOutcome,
AcpPermissionRequest,
} from './acpProtocol.ts';
import type { AcpQuestionUplinkDeps } from "./acpQuestionUplink/acpQuestionUplinkDeps.ts";
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';
export type { AcpQuestionUplinkDeps } from "./acpQuestionUplink/acpQuestionUplinkDeps.ts";

/** ACP 面的提问上行：单选走权限原语，多选/开放题走 elicitation form。 */
export class AcpQuestionUplink {
  /** 服务端注入的原语。 */
  private readonly deps: AcpQuestionUplinkDeps;

  /**
   * @param deps 服务端注入的原语（pending 表 / 请求 id / 取消追踪的薄封装）。
   */
  public constructor(deps: AcpQuestionUplinkDeps) {
    this.deps = deps;
  }

  /**
   * 取 UserResponder 视图（装配进 AcpSessionOptions.userResponder）。
   * @returns 以 acp-question 为名的回答端口。
   */
  public responder(): UserResponder {
    return {
      name: 'acp-question',
      ask: (questions, context) => this.ask(questions, context),
    };
  }

  /**
   * 逐题上行并收集回答（多题顺序问，避免客户端并发弹窗打架）。
   * @param questions 本次提问（原样来自 ask_user 工具）。
   * @param context 提问上下文（sessionId 用于取消追踪归属）。
   * @returns 与 questions 同序的回答；不可承载的题为空选择。
   */
  private async ask(
    questions: readonly AskQuestion[],
    context?: AskContext,
  ): Promise<readonly AskAnswer[]> {
    const sessionId = context?.sessionId ?? '';
    const answers: AskAnswer[] = [];
    // P2-2（审查修复）：多题串行问，能力门抛错时把**已收集的回答**带进错误文本——
    // 上游把抛错转成工具失败结果，模型至少能看到前几题的用户答案，不再整体丢弃。
    let index = 0;
    try {
      for (const question of questions) {
        answers.push(await this.askOne(sessionId, question));
        index += 1;
      }
    } catch (error) {
      const prefix = answers.length > 0
        ? `已收到前 ${String(answers.length)} 题回答：${JSON.stringify(answers)}；`
        : '';
      throw new AttestError(ErrorCode.NETWORK_ERROR, `${prefix}${error instanceof Error ? error.message : String(error)}`);
    }
    return answers;
  }

  /**
   * 单题上行：单选走 request_permission；多选/开放题走 elicitation（能力未声明则占位）。
   * @param sessionId 会话 id（取消追踪归属；可为空串）。
   * @param question 单题。
   * @returns 该题的回答（selected 为所选 label，custom 为开放题自由文本）。
   */
  private async askOne(sessionId: string, question: AskQuestion): Promise<AskAnswer> {
    const empty: AskAnswer = { id: question.id, selected: [] };
    const options = question.options ?? [];
    if (options.length === 0) return this.askOpen(sessionId, question, empty);
    if (question.multiSelect === true) return this.askMulti(sessionId, question, options, empty);
    const id = this.deps.allocateId();
    this.deps.trackPermission(sessionId, id);
    const permission: AcpPermissionRequest = {
      sessionId,
      toolCall: {
        toolCallId: `ask-${String(id)}`,
        title: AcpQuestionUplink.titleOf(question),
        name: TOOL_NAMES.askUser,
        kind: 'other',
        status: 'pending',
      },
      options: options.map((option) => ({
        optionId: option.label,
        name: option.label,
        kind: 'allow_once',
      })),
    };
    try {
      const outcome = await new Promise<AcpPermissionOutcome>((resolve) => {
        this.deps.registerPending(id, resolve);
        this.deps.sendRequest(id, permission);
      });
      if (outcome.outcome !== 'selected' || outcome.optionId === '') return empty;
      // 2026-11-12 审计 P1（M50）：单选与多选同一白名单口径——回传 optionId 必须命中
      // 本次提供的选项标签（旧实现单选不过滤，伪造 id 直通记录为用户回答）。
      if (!options.some((option) => option.label === outcome.optionId)) return empty;
      return { id: question.id, selected: [outcome.optionId] };
    } finally {
      this.deps.untrackPermission(sessionId, id);
    }
  }

  /**
   * 多选题：elicitation form 的 array + items.enum；只接受提供过的选项标签。
   * @param sessionId 会话 id。
   * @param question 多选题。
   * @param options 选项集。
   * @param empty 空回答（能力不足 / 取消时复用）。
   * @returns 回答。
   */
  private async askMulti(
    sessionId: string,
    question: AskQuestion,
    options: readonly AskOption[],
    empty: AskAnswer,
  ): Promise<AskAnswer> {
    // R17（PLAN-2026-11-M E8）：客户端未声明 elicitation 能力时**显式失败**而非静默空回答——
    // 旧行为让模型以为用户交了空选（误导后续决策）；失败文本可行动（改用单选题）。
    if (!this.deps.supportsElicitationForm) {
      throw new AttestError(ErrorCode.INTERNAL_ERROR, 
        'ACP 客户端未声明 elicitation 能力，无法上行多选/开放题。请改用单选问题，或在 ACP 会话配置中启用 elicitation 支持。',
      );
    }
    const labels = options.map((option) => option.label);
    const response = await this.requestElicitation(sessionId, {
      sessionId,
      mode: 'form',
      message: AcpQuestionUplink.titleOf(question),
      requestedSchema: {
        type: 'object',
        properties: {
          answer: {
            type: 'array',
            title: question.question,
            items: { type: 'string', enum: labels },
            minItems: 0,
          },
        },
        required: ['answer'],
      },
    });
    if (response.action !== 'accept') return empty;
    const raw = response.content?.['answer'];
    const selected = Array.isArray(raw)
      ? raw.filter((value): value is string => typeof value === 'string' && labels.includes(value))
      : [];
    return { id: question.id, selected };
  }

  /**
   * 开放题：elicitation form 的 string；空白文本等价未作答。
   * @param sessionId 会话 id。
   * @param question 开放题。
   * @param empty 空回答（能力不足 / 取消时复用）。
   * @returns 回答（custom 为自由文本）。
   */
  private async askOpen(
    sessionId: string,
    question: AskQuestion,
    empty: AskAnswer,
  ): Promise<AskAnswer> {
    // R17（PLAN-2026-11-M E8）：客户端未声明 elicitation 能力时**显式失败**而非静默空回答——
    // 旧行为让模型以为用户交了空选（误导后续决策）；失败文本可行动（改用单选题）。
    if (!this.deps.supportsElicitationForm) {
      throw new AttestError(ErrorCode.INTERNAL_ERROR, 
        'ACP 客户端未声明 elicitation 能力，无法上行多选/开放题。请改用单选问题，或在 ACP 会话配置中启用 elicitation 支持。',
      );
    }
    const response = await this.requestElicitation(sessionId, {
      sessionId,
      mode: 'form',
      message: AcpQuestionUplink.titleOf(question),
      requestedSchema: {
        type: 'object',
        properties: {
          answer: { type: 'string', title: question.question },
        },
        required: ['answer'],
      },
    });
    if (response.action !== 'accept') return empty;
    const raw = response.content?.['answer'];
    const text = typeof raw === 'string' ? raw.trim() : '';
    return text === '' ? empty : { id: question.id, selected: [], custom: text };
  }

  /**
   * 发 elicitation/create 并等待响应；超时/取消由服务端 pending 表兑现。
   * @param sessionId 会话 id。
   * @param request 表单请求。
   * @returns 用户动作与内容。
   */
  private async requestElicitation(
    sessionId: string,
    request: AcpElicitationRequest,
  ): Promise<AcpElicitationResponse> {
    const id = this.deps.allocateId();
    this.deps.trackPermission(sessionId, id);
    try {
      return await new Promise<AcpElicitationResponse>((resolve) => {
        this.deps.registerElicitationPending(id, resolve);
        this.deps.sendElicitation(id, request);
      });
    } finally {
      this.deps.untrackPermission(sessionId, id);
    }
  }

  /**
   * 提问标题（header 前缀 + 多选标记）；elicitation 的 message 与 permission 的 title 共用。
   * @param question 单题。
   * @returns 展示标题。
   */
  private static titleOf(question: AskQuestion): string {
    const prefix =
      question.header !== undefined && question.header !== '' ? `【${String(question.header)}】` : '';
    const suffix = question.multiSelect === true ? `（可多选）` : '';
    return prefix + question.question + suffix;
  }
}
