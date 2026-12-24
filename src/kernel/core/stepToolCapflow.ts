import type { CapFlowDecision } from '../../contracts/ports/security/capflow/capFlowDecision.ts';
import type { CapFlowPort } from '../../contracts/ports/security/capflow/capFlowPort.ts';
import { APPROVAL_SOURCE_CAPFLOW_CONFIRM } from '../../contracts/ports/runtime/approval/approvalRequest.ts';
import type { ToolCall } from '../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../contracts/ports/tool/tool/toolContext.ts';
import { IN_PROCESS_DERIVED_TOOL_NAMES, TOOL_NAMES } from '../../contracts/ports/tool/toolNames.ts';
import { TOOL_ERROR_CODE } from '../../contracts/ports/tool/tool/toolResult.ts';
import type { ToolErrorCode } from '../../contracts/ports/tool/tool/toolResult/toolErrorCode.ts';
import { HarnessTexts } from './harnessTexts/harnessTexts.ts';
import { ToolCallAuditTrail } from './loop/toolCallAuditTrail.ts';
import { ApprovalTimeout } from './approvalTimeout.ts';
import { ApprovalSuspendedError } from '../../contracts/errors/approvalSuspendedError.ts';
import { CancelledError } from '../../foundation/cancelledError.ts';
import { StepCancellation } from '../../foundation/stepCancellation.ts';
import { ApprovalSuspendPolicy } from './approvalSuspendPolicy.ts';
import { AgentResumeGate } from './agent/agentResumeGate.ts';
import { ToolCallPairing } from './loop/toolCallPairing.ts';
import { ToolOutputLeak } from './loop/toolOutputLeak.ts';
import type { ToolCapflowDeps } from './stepTypes/toolCapflowDeps.ts';
import { ToolTargets } from './toolTargets.ts';

export class StepToolCapflow {
  /**
   * CapFlow 拒绝（能力数据流 / 指令信道 / 确认门）的机读码。
   *
   * 值表常量而非字面量：`policy-denial` 是「策略拒绝不得计入工具健康失败」的机读依据，
   * 面板/监督内核据此与真实故障分开（文案不参与判定）。
   */
  public static readonly POLICY_DENIAL_CODE: ToolErrorCode = TOOL_ERROR_CODE.policyDenial;

  public constructor(
    private readonly deps: ToolCapflowDeps,
    private readonly pairing: ToolCallPairing,
    private readonly auditTrail: ToolCallAuditTrail,
    private readonly inheritedSourceMaxChars: number,
    private readonly capflow: CapFlowPort | undefined,
  ) {}
  public async blocked(call: ToolCall, sessionId: string, signal = this.deps.signal): Promise<boolean> {
    if (this.capflow === undefined) return false;
    if (await this.assessCapflow(call, { sessionId, signal })) return true;
    if (IN_PROCESS_DERIVED_TOOL_NAMES.has(call.name)) {
        // M103/M108 指令信道完整性：派生调用的自由文本（task/goal/spec 步骤 prompts）
        // 携带本会话工具输出 verbatim 片段 ⇒ boundary laundering，enforce 拒 / shadow
        // 留证。逐条查，首条命中即拒（可选端口方法——第三方实现省略时零行为）。
        if (this.capflow.assessInstructionChannel !== undefined) {
          for (const text of this.derivedTextsOf(call)) {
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
  private async assessCapflow(call: ToolCall, context: Pick<ToolContext, 'sessionId' | 'signal'>): Promise<boolean> {
    let decision;
    try {
      decision = this.capflow?.assess({ name: call.name });
    } catch (error) {
      this.deps.recorder.diagnostics?.warn('tool.capflow.assess_failed', { tool: call.name, error: String(error) });
      this.pairing.stageCall(call);
      this.pairing.stageFailure(
        call,
        '能力策略无法裁决，已拒绝工具调用',
        StepToolCapflow.POLICY_DENIAL_CODE,
      );
      return true;
    }
    if (decision === undefined) {
      return false;
    }
    // R4/p02-3：**先判 blocked**。契约已收成判别式联合（blocked 分支不含 requireApproval），
    // 顺序仍必须如此——`CapFlowPort` 是公开契约，手写 JS 实现仍可能返回
    // `{blocked:true, requireApproval:true}`；先判确认门会把「拒绝」降级成「人审可放行」，
    // 审批者点 allow 即执行。拒绝优先 = fail-closed。
    if (decision.blocked) {
      const reason = HarnessTexts.runtime('capflowDenied', { detail: decision.detail ?? decision.ruleId ?? '' });
      this.deps.recorder.diagnostics?.warn('tool.capflow.blocked', { tool: call.name, callId: call.id, rule: decision.ruleId });
      this.pairing.stageCall(call);
      this.pairing.stageFailure(call, reason, StepToolCapflow.POLICY_DENIAL_CODE);
      return true;
    }
    // M99 确认门：require-approval ⇒ 审批端口裁决（裁决与执行按 callId + 请求摘要绑定，
    // 复用审批审计通道——防「批准 A、执行 B」的 TOCTOU 劫持）。
    if (decision.requireApproval === true) {
      return this.confirmCapflow(call, context, decision);
    }
    if (decision.ruleId !== undefined) {
      this.deps.recorder.diagnostics?.warn('tool.capflow.shadow', { tool: call.name, callId: call.id, rule: decision.ruleId });
    }
    return false;
  }

  /**
   * 派生边的指令信道文本（与 subagent/run_goal/run_workflow 同一条 CFI 口径）。
   *
   * 2026-12-12 CR4：`run_plan` 此前完全遗漏——它的每步 prompt 就是 todo 的 `content`
   * （`RunPlanTool.buildSteps` 逐字透传给 `WorkflowRunner`），而 todo 内容是模型自己经
   * `todo_write` 写的：把不可信工具输出原文粘进 todo 再起 run_plan，子会话就把这段不可信
   * 数据当指令执行（boundary laundering）。todo 快照随事件流落盘（每次 `todo_write` /
   * `run_plan` 回写都会 emit），这里从最近的 `todo` 事件取未完成项内容，成本有界。
   *
   * @param call 工具调用。
   * @returns 需要送 CFI 判定的派生文本列表。
   */
  private derivedTextsOf(call: ToolCall): readonly string[] {
    const args = call.arguments;
    if (call.name === TOOL_NAMES.runPlan) {
      return this.pendingTodoContentsOf();
    }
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

  /**
   * 最近一次 todo 快照里**未完成**项的内容（`run_plan` 实际会执行的步骤 prompt）。
   *
   * 口径与 `RunPlanTool.handle` 一致（`status !== 'completed'` 才入计划）；无 todo 事件
   * 时返回空数组（此时 `run_plan` 会以「没有未完成的 todo 步骤」失败，无需判定）。
   *
   * @returns 未完成项内容列表（按快照顺序）。
   */
  private pendingTodoContentsOf(): readonly string[] {
    const events = this.deps.recorder.allEvents();
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index];
      if (event === undefined || event.type !== 'todo') continue;
      const payload = event.payload as { todos?: unknown } | undefined;
      const todos = payload?.todos;
      if (!Array.isArray(todos)) return [];
      const out: string[] = [];
      for (const todo of todos) {
        if (todo === null || typeof todo !== 'object') continue;
        const item = todo as { content?: unknown; status?: unknown };
        if (item.status === 'completed') continue;
        const content = StepToolCapflow.coercedTextOf(item.content)?.trim();
        if (content !== undefined && content !== '') out.push(content);
      }
      return out;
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
          this.deps.recorder.diagnostics?.warn('tool.capflow.cfi_shadow', { tool: call.name, callId: call.id, rule: decision.ruleId });
        }
        return false;
      }
      const reason = decision.detail ?? decision.ruleId ?? 'cfi';
      this.deps.recorder.diagnostics?.warn('tool.capflow.cfi_blocked', { tool: call.name, callId: call.id, rule: decision.ruleId });
      this.pairing.stageCall(call);
      this.pairing.stageFailure(
        call,
        HarnessTexts.runtime('capflowCfiDenied', { detail: reason }),
        StepToolCapflow.POLICY_DENIAL_CODE,
      );
      return true;
    } catch (error) {
      this.deps.recorder.diagnostics?.warn('tool.capflow.cfi_assess_failed', { tool: call.name, error: String(error) });
      this.pairing.stageCall(call);
      this.pairing.stageFailure(
        call,
        '指令来源策略无法裁决，已拒绝委托',
        StepToolCapflow.POLICY_DENIAL_CODE,
      );
      return true;
    }
  }

  private async confirmCapflow(
    call: ToolCall,
    { sessionId, signal }: Pick<ToolContext, 'sessionId' | 'signal'>,
    decision: CapFlowDecision,
  ): Promise<boolean> {
    const observer = this.auditTrail.approvalObserver();
    const shouldSuspend = ApprovalSuspendPolicy.enabled(this.deps);
    // R4/p11-4：确认门的等待上限与门禁审批**同一份配置**（`ToolGateOptions.approvalTimeoutMs`
    // 经 `ToolGatePort` 暴露）。此前硬编码 `ApprovalTimeout.DEFAULT_MS`，嵌入方配 0（只等人）
    // 或 30s 时确认门仍等 5 分钟，且 discard/挂起时机与门禁侧不一致。
    // 第三方门禁实现不声明该字段时回落库级默认（行为与改造前一致）。
    const approvalTimeoutMs = this.deps.gate?.approvalTimeoutMs ?? ApprovalTimeout.DEFAULT_MS;
    // 真实目标（与门禁审批同一口径）——RuleApproval 命令条件规则据此正确命中。
    const target = ToolTargets.of(call).join(', ');
    this.auditTrail.rememberDigest(call.id, this.auditTrail.digestOf(call, sessionId));
    try {
      if (observer !== undefined) {
        try {
          observer({ phase: 'request', sessionId, callId: call.id, toolName: call.name, target });
        } catch (error) {
          this.deps.recorder.diagnostics?.warn('tool.capflow.approval_observer_failed', { error: String(error) });
        }
      }
      let approved: boolean;
      const approvalRequest = {
        sessionId,
        callId: call.id,
        toolName: call.name,
        target,
        args: call.arguments,
        source: APPROVAL_SOURCE_CAPFLOW_CONFIRM,
      };
      try {
        const verdict = AgentResumeGate.takeApproval(sessionId, call.id) ? 'allow' : await StepCancellation.wait(
          ApprovalTimeout.decision(
            this.deps.approvals.decide(approvalRequest),
            { ms: approvalTimeoutMs, onTimeout: () => {
              this.deps.approvals.discard?.(approvalRequest);
              if (shouldSuspend) ApprovalTimeout.suspend(approvalRequest, 'approval');
              return 'deny' as const;
            } }, 'deny' as const,
          ),
          // 与门禁审批同口径：Stop 必须能打断确认门等待（只等人 / 5 分钟窗口内都要可取消）。
          signal,
        );
        approved = verdict === 'allow';
      } catch (error) {
        if (error instanceof CancelledError) {
          this.deps.approvals.discard?.(approvalRequest);
          throw error;
        }
        if (ApprovalSuspendedError.is(error)) {
          this.deps.recorder.toolCall(call.id, call.name, call.arguments);
          throw error;
        }
        // fail-closed：确认门的审批端口故障按拒绝（不静默放行）。
        this.deps.recorder.diagnostics?.warn('tool.capflow.approval_failed', {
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
          this.deps.recorder.diagnostics?.warn('tool.capflow.approval_observer_failed', { error: String(error) });
        }
      }
      if (approved) {
        this.deps.recorder.diagnostics?.warn('tool.capflow.approved', { tool: call.name, callId: call.id, rule: decision.ruleId });
        return false;
      }
      const reason = HarnessTexts.runtime('capflowApprovalDenied', {
        detail: decision.detail ?? decision.ruleId ?? '',
      });
      this.deps.recorder.diagnostics?.warn('tool.capflow.approval_denied', { tool: call.name, callId: call.id, rule: decision.ruleId });
      this.pairing.stageCall(call);
      this.pairing.stageFailure(call, reason, StepToolCapflow.POLICY_DENIAL_CODE);
      return true;
    } finally {
      // P2-2：摘要绑定 try/finally 配对——observer 异常不泄漏 approvalDigests 条目。
      this.auditTrail.forgetDigest(call.id);
    }
  }
}
