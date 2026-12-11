import type { CapFlowDecision } from '../../contracts/ports/security/capflow/capFlowDecision.ts';
import type { CapFlowPort } from '../../contracts/ports/security/capflow/capFlowPort.ts';
import type { ToolCall } from '../../contracts/ports/tool/tool/toolCall.ts';
import { IN_PROCESS_DERIVED_TOOL_NAMES, TOOL_NAMES } from '../../contracts/ports/tool/toolNames.ts';
import { HarnessTexts } from '../util/harnessTexts/harnessTexts.ts';
import { log } from '../util/logger.ts';
import { ToolCallAuditTrail } from './loop/toolCallAuditTrail.ts';
import { ApprovalTimeout } from './approvalTimeout.ts';
import { ApprovalSuspendedError } from './approvalSuspendedError.ts';
import { ApprovalSuspendPolicy } from './approvalSuspendPolicy.ts';
import { AgentResumeGate } from './agent/agentResumeGate.ts';
import { ToolCallPairing } from './loop/toolCallPairing.ts';
import { ToolOutputLeak } from './loop/toolOutputLeak.ts';
import type { StepRunnerDeps } from './stepTypes/stepRunnerDeps.ts';
import { ToolTargets } from './toolTargets.ts';

export class StepToolCapflow {
  public constructor(
    private readonly deps: StepRunnerDeps,
    private readonly pairing: ToolCallPairing,
    private readonly auditTrail: ToolCallAuditTrail,
    private readonly inheritedSourceMaxChars: number,
    private readonly capflow: CapFlowPort | undefined,
  ) {}
  public async blocked(call: ToolCall, sessionId: string): Promise<boolean> {
    if (this.capflow === undefined) return false;
if (await this.assessCapflow(call, sessionId)) return true;
if (IN_PROCESS_DERIVED_TOOL_NAMES.has(call.name)) {
        // M103/M108 指令信道完整性：派生调用的自由文本（task/goal/spec 步骤 prompts）
        // 携带本会话工具输出 verbatim 片段 ⇒ boundary laundering，enforce 拒 / shadow
        // 留证。逐条查，首条命中即拒（可选端口方法——第三方实现省略时零行为）。
        if (this.capflow.assessInstructionChannel !== undefined) {
          for (const text of StepToolCapflow.derivedTextsOf(call)) {
            if (await this.assessInstructionChannel(call, sessionId, text)) return true;
          }
        }
        // M105 跨代理 provenance 保持：委托在 CapFlow 层放行即打继承标记（信任判定封装
        // 在策略内——mode off / 无不可信能力零操作）。与 CFI 可选方法**各自独立判定**
        // （review-r16 P2-1：第三方端口只实现其一不得静默丢另一个）。后续门禁（委托
        // 令牌/审批）若再拒，标记已按保守方向生效（污点只增不减，M100 单调性同向；
        // 被拒委托无子会话产生，标记只影响本会话后续动作的规则面——保守有据）。
        if (this.capflow.observeInherited !== undefined) {
          this.capflow.observeInherited();
        }
      }
    return false;
  }
private async assessCapflow(call: ToolCall, sessionId: string): Promise<boolean> {
    let decision;
    try {
      decision = this.capflow?.assess({ name: call.name });
    } catch (error) {
      log.warn('tool.capflow.assess_failed', { tool: call.name, error: String(error) });
      this.pairing.stageCall(call);
      this.pairing.stageFailure(call, '能力策略无法裁决，已拒绝工具调用');
      return true;
    }
    if (decision === undefined) {
      return false;
    }
    // M99 确认门：require-approval ⇒ 审批端口裁决（裁决与执行按 callId + 请求摘要绑定，
    // 复用审批审计通道——防「批准 A、执行 B」的 TOCTOU 劫持）。
    if (decision.requireApproval === true) {
      return await this.confirmCapflow(call, sessionId, decision);
    }
    if (!decision.blocked) {
      if (decision.ruleId !== undefined) {
        log.warn('tool.capflow.shadow', { tool: call.name, callId: call.id, rule: decision.ruleId });
      }
      return false;
    }
    const reason = HarnessTexts.runtime('capflowDenied', { detail: decision.detail ?? decision.ruleId ?? '' });
    log.warn('tool.capflow.blocked', { tool: call.name, callId: call.id, rule: decision.ruleId });
    this.pairing.stageCall(call);
    this.pairing.stageFailure(call, reason);
    return true;
  }

private static derivedTextsOf(call: ToolCall): readonly string[] {
    const args = call.arguments;
    if (call.name === TOOL_NAMES.subagent) {
      const task = StepToolCapflow.coercedTextOf(args['task'])?.trim();
      return task === undefined || task === '' ? [] : [task];
    }
    if (call.name === TOOL_NAMES.runGoal) {
      const goal = StepToolCapflow.coercedTextOf(args['goal'])?.trim();
      return goal === undefined || goal === '' ? [] : [goal];
    }
    if (call.name === TOOL_NAMES.runWorkflow) {
      const spec: unknown = args['spec'];
      if (spec === null || typeof spec !== 'object') return [];
      const steps: unknown = (spec as { steps?: unknown }).steps;
      if (!Array.isArray(steps)) return [];
      const texts: string[] = [];
      for (const step of steps) {
        if (step === null || typeof step !== 'object') continue;
        const prompt = StepToolCapflow.coercedTextOf((step as { prompt?: unknown }).prompt);
        if (prompt !== undefined && prompt !== '') texts.push(prompt);
      }
      return texts;
    }
    return [];
  }

private static coercedTextOf(value: unknown): string | undefined {
    if (value === undefined || value === null) return undefined;
    return String(value);
  }

private async assessInstructionChannel(call: ToolCall, _sessionId: string, task: string): Promise<boolean> {
    try {
      const outputs = ToolOutputLeak.recentOutputsOf(this.deps.recorder.allEvents());
      const decision = this.capflow?.assessInstructionChannel?.({
        task,
        recentOutputs: outputs,
        // M106：委托边显式携带的父代 task 入洗白源（策略侧按 inherited-untrusted 信任门
        // 消费——根会话 undefined，顶层 user 永不入源）；与 recentOutputsOf 同口径截
        // 2KiB（review-r16 P3-1：匹配成本有界）。
        ...(this.deps.capflowInheritedTask !== undefined
          ? { inheritedSources: [this.deps.capflowInheritedTask.slice(0, this.inheritedSourceMaxChars)] }
          : {}),
      });
      if (decision === undefined || !decision.blocked) {
        if (decision?.ruleId !== undefined) {
          log.warn('tool.capflow.cfi_shadow', { tool: call.name, callId: call.id, rule: decision.ruleId });
        }
        return false;
      }
      const reason = decision.detail ?? decision.ruleId ?? 'cfi';
      log.warn('tool.capflow.cfi_blocked', { tool: call.name, callId: call.id, rule: decision.ruleId });
      this.pairing.stageCall(call);
      this.pairing.stageFailure(
        call,
        HarnessTexts.runtime('capflowCfiDenied', { detail: reason }),
      );
      return true;
    } catch (error) {
      log.warn('tool.capflow.cfi_assess_failed', { tool: call.name, error: String(error) });
      this.pairing.stageCall(call);
      this.pairing.stageFailure(call, '指令来源策略无法裁决，已拒绝委托');
      return true;
    }
  }

private async confirmCapflow(
    call: ToolCall,
    sessionId: string,
    decision: CapFlowDecision,
  ): Promise<boolean> {
    const observer = this.auditTrail.approvalObserver();
    const shouldSuspend = ApprovalSuspendPolicy.enabled(this.deps);
    // 真实目标（与门禁审批同一口径）——RuleApproval 命令条件规则据此正确命中。
    const target = ToolTargets.of(call).join(', ');
    this.auditTrail.rememberDigest(call.id, this.auditTrail.digestOf(call, sessionId));
    try {
      if (observer !== undefined) {
        try {
          observer({ phase: 'request', sessionId, callId: call.id, toolName: call.name, target });
        } catch (error) {
          log.warn('tool.capflow.approval_observer_failed', { error: String(error) });
        }
      }
      let approved: boolean;
      try {
        const verdict = AgentResumeGate.takeApproval(sessionId, call.id) ? 'allow' : await ApprovalTimeout.decision(
          this.deps.approvals.decide({
            sessionId,
            callId: call.id,
            toolName: call.name,
            target,
            args: call.arguments,
            source: 'capflow-confirm',
          }),
          { ms: ApprovalTimeout.DEFAULT_MS, onTimeout: () => {
            const request = { sessionId, callId: call.id, toolName: call.name, target, args: call.arguments, source: 'capflow-confirm' as const };
            this.deps.approvals.discard?.(request);
            if (shouldSuspend) ApprovalTimeout.suspend(request, 'approval');
            return 'deny' as const;
          } }, 'deny' as const,
        );
        approved = verdict === 'allow';
      } catch (error) {
        if (ApprovalSuspendedError.is(error)) {
          this.deps.recorder.toolCall(call.id, call.name, call.arguments);
          throw error;
        }
        // fail-closed：确认门的审批端口故障按拒绝（不静默放行）。
        log.warn('tool.capflow.approval_failed', {
          tool: call.name,
          callId: call.id,
          rule: decision.ruleId,
          error: String(error),
        });
        approved = false;
      }
      if (observer !== undefined) {
        try {
          observer({
            phase: 'answer',
            sessionId,
            callId: call.id,
            toolName: call.name,
            target,
            approved,
            reason: decision.ruleId,
          });
        } catch (error) {
          log.warn('tool.capflow.approval_observer_failed', { error: String(error) });
        }
      }
      if (approved) {
        log.warn('tool.capflow.approved', { tool: call.name, callId: call.id, rule: decision.ruleId });
        return false;
      }
      const reason = HarnessTexts.runtime('capflowApprovalDenied', {
        detail: decision.detail ?? decision.ruleId ?? '',
      });
      log.warn('tool.capflow.approval_denied', { tool: call.name, callId: call.id, rule: decision.ruleId });
      this.pairing.stageCall(call);
      this.pairing.stageFailure(call, reason);
      return true;
    } finally {
      // P2-2：摘要绑定 try/finally 配对——observer 异常不泄漏 approvalDigests 条目。
      this.auditTrail.forgetDigest(call.id);
    }
  }
}
