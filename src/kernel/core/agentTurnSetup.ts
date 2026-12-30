import { ReasoningBudget, type ReasoningEffort } from './turn/reasoningBudget.ts';
import type { AgentTurnSetupDeps } from "./agentTurnSetup/agentTurnSetupDeps.ts";
import { InterruptedToolCalls } from './interruptedToolCalls.ts';
import { ResumeCommandResolver } from './resumeCommandResolver.ts';
import { AgentResumeGate } from './agent/agentResumeGate.ts';
import { TaskComplexityClassifier } from './planning/taskComplexityClassifier.ts';
import { ResumeGuidance } from './resumeGuidance.ts';
export type { AgentTurnInput } from "./agentTurnSetup/agentTurnInput.ts";
export type { AgentTurnSetupDeps } from "./agentTurnSetup/agentTurnSetupDeps.ts";

import type { AgentTurnInput } from "./agentTurnSetup/agentTurnInput.ts";

/** 回合开场：初始化 → 恢复命令 → 崩溃对账 → 用户输入。恢复调用延迟到完整工具执行器执行。 */
export class AgentTurnSetup {
  /** 执行回合开场。@param deps 回合端口。@param input 用户输入与恢复命令。@returns 生效提示。 */
  public static async beginTurn(deps: AgentTurnSetupDeps, input: AgentTurnInput): Promise<string> {
    deps.openSession(input.recorder, input.eventLog, input.prompt, input.sessionId, input.mode);
    // R1：宿主恢复命令确定性落账（在补录判定之前——挂起 callId 状态由「未知」变「已裁决」）。
    // apply 逐条做 digest 现场复核 + 结果/新 tool_call 落账 + approvals.complete? 注入；
    // 命令全量校验已在 resumeSuspended 完成，此处失败即现场漂移（fail-closed 上抛）。
    if ((input.resumes ?? []).length > 0) {
      await AgentTurnSetup.applyResumes(deps, input);
    }
    // 崩溃对账：悬空 tool_call 补「状态未知」结果，避免模型当成从未执行而重跑。
    // R1：登记在 `turn_interrupted` 里的挂起 callId **跳过补录**——它们是「已知挂起」，
    // 结论由宿主 resume 注入，补录成失败会让 approve 注入失效。
    if (input.mode !== 'run') {
      const resumedIds = new Set((input.resumes ?? []).map((command) => command.requestId));
      const suspendedIds = new Set(
        InterruptedToolCalls.suspendedRequestsOf(input.eventLog.all())
          .map((entry) => entry.requestId)
          .filter((requestId) => !resumedIds.has(requestId)),
      );
      InterruptedToolCalls.recordInto(
        input.recorder,
        input.eventLog.all(),
        deps.resolveInterrupted,
        suspendedIds,
      );
    }
    const effective =
      input.mode === 'resume' && input.prompt.trim() === ''
        ? ResumeGuidance.build(input.eventLog.all())
        : input.prompt;
    deps.requirePlanning(effective, input.recorder);
    // 长时程 primer 必须排在 user 事件之前：模型看到的顺序是「约束 → 任务 → 历史」。
    deps.beginLongHorizon?.(effective, input.recorder, input.sessionId);
    input.recorder.user(effective, input.images, input.files);
    return effective;
  }

  /** 复核并安排恢复调用。@param deps 回合端口。@param input 含已验证命令的开场输入。 */
  private static async applyResumes(deps: AgentTurnSetupDeps, input: AgentTurnInput): Promise<void> {
    const events = input.eventLog.all();
    const digests = new Map(
      InterruptedToolCalls.suspendedRequestsOf(events).map((entry) => [entry.requestId, entry.payloadDigest]),
    );
    for (const command of input.resumes ?? []) {
      const recorderAdapter = {
        toolResult: (callId: string, ok: boolean, output?: string, error?: string): unknown =>
          input.recorder.toolResult(callId, ok, output, error),
        toolCall: (callId: string, name: string, args: Record<string, unknown>): unknown =>
          AgentResumeGate.schedule({ id: callId, name, arguments: args }),
      };
      const resolution = await ResumeCommandResolver.apply(
        recorderAdapter,
        deps.approvals,
        events,
        command,
        digests.get(command.requestId) ?? '',
      );
      // 仅消费已认证、已核对原参数且确有接续调用的挂起项。普通重试无权关闭未决意图。
      if (resolution.newCallId) deps.closeSuspended?.(command.requestId, resolution.newCallId);
      // 审计锚在落账之后（payload 里 overrideApplied 只标已应用，不重复入参正文）。
      input.recorder.turnResumed(command.requestId, command.action, command.overrideArgs);
    }
  }

  /**
   * 本轮 executor 的推理强度：复杂度分层 + 用户显式配置优先。
   * @param configured 用户配置的推理档位。
   * @param prompt 本轮用户提示。
   * @returns 推理强度；`undefined` 表示不下发。
   */
  public static executorReasoningEffort(
    configured: ReasoningEffort | undefined,
    prompt: string,
    environment: NodeJS.ProcessEnv = {},
  ): ReasoningEffort | undefined {
    return ReasoningBudget.executor(configured, TaskComplexityClassifier.assess(prompt).complex, environment);
  }
}
