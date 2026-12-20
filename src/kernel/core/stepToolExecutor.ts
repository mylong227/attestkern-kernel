import type { ToolGatePort } from '../../contracts/ports/runtime/toolGatePort.ts';
import type { RuntimeFlagsPort } from '../../contracts/ports/runtime/runtimeFlagsPort.ts';
import { AgentResumeGate } from './agent/agentResumeGate.ts';
import type { ToolResourceGatePort } from '../../contracts/ports/runtime/toolResourceGatePort.ts';
import type { CapFlowPort } from '../../contracts/ports/security/capflow/capFlowPort.ts';
import type { ToolCall } from '../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolResult } from '../../contracts/ports/tool/tool/toolResult.ts';
import { TOOL_ERROR_CODE } from '../../contracts/ports/tool/tool/toolResult.ts';
import type { ToolErrorCode } from '../../contracts/ports/tool/tool/toolResult/toolErrorCode.ts';
import { TOOL_NAMES } from '../../contracts/ports/tool/toolNames.ts';
import { EnforcementModeResolver, type EnforcementMode } from '../security/enforcementModeResolver.ts';
import { ProvenanceTracker } from '../security/provenanceTracker.ts';
import { SupervisorHealthSignal } from '../../foundation/supervisorHealthSignal.ts';
import { CancellationClassifier } from '../../foundation/cancellationClassifier.ts';
import { ApprovalSuspendedError } from './approvalSuspendedError.ts';
import { ApprovalSuspendPolicy } from './approvalSuspendPolicy.ts';
import { ErrorMessage } from '../../foundation/errorMessage.ts';
import { HarnessTexts } from '../util/harnessTexts/harnessTexts.ts';
import { log } from '../util/logger.ts';
import { CancelledError } from './loop/cancelledError.ts';
import { PoisonToolTracker } from './loop/poisonToolTracker.ts';
import { ResourceLockFailure } from './loop/resourceLockFailure.ts';
import { StepAuthorizationGate } from './loop/stepAuthorizationGate.ts';
import { StepCancellation } from './loop/stepCancellation.ts';
import { StepCtaEnforcer } from './loop/stepCtaEnforcer.ts';
import { StepDelegationGate } from './loop/stepDelegationGate.ts';
import { StepEffectRecorder } from './loop/stepEffectRecorder.ts';
import { ToolCallAuditTrail } from './loop/toolCallAuditTrail.ts';
import { ToolCallPairing } from './loop/toolCallPairing.ts';
import { ToolExecutionGuard } from './loop/toolExecutionGuard.ts';
import { ToolExecutionError } from './loop/toolExecutionError.ts';
import { ToolOutputLeak } from './loop/toolOutputLeak.ts';
import { ToolResultPipeline } from './loop/toolResultPipeline.ts';
import { ToolResultRecorder, type ToolHookContext } from './loop/toolResultRecorder.ts';
import { ToolScheduler } from './loop/toolScheduler.ts';
import { RuntimeFlags } from './runtimeFlags.ts';
import { StepToolCapflow } from './stepToolCapflow.ts';
import type { ToolBatchDeps } from './stepTypes/toolBatchDeps.ts';
import { MUTATING_TOOLS, ToolGate } from './toolGate.ts';
import { ToolTargets } from './toolTargets.ts';
import { ToolResourceGate } from './toolResourceGate.ts';

/**
 * 单步工具执行协作者：门禁 → pre 钩子 →（native | JS）执行 → post 钩子 → 结果记录。
 * 不可动约束：pre 先于执行；任何环节抛错绝不回退重跑且必须补配对失败结果；
 * 每个 tool_call 必须在同一批内落配对的 tool_result（wire 层硬要求）。
 */
export class StepToolExecutor {
  /**
   * 门禁自身异常（fail-closed 拒绝）的机读码（R4/p03-3 生产者登记）。
   *
   * 「门禁没查成」与「策略拒绝」共用 `policy-denial`：对下游（metrics/监督内核）而言
   * 两者的行为语义一致（都不是工具健康失败），故不新增码位。
   */
  public static readonly GATE_EXCEPTION_CODE: ToolErrorCode = TOOL_ERROR_CODE.policyDenial;

  private readonly capflowGate: StepToolCapflow;
  /** 工具门禁（审批 + 沙箱 + 计划态 + 监督否决）：native 与 JS 路径共用。 */
  private readonly gate: ToolGatePort;
  /** 工具并行调度器（V2）：读类并行、写类屏障、model-order 提交。 */
  private readonly scheduler: ToolScheduler;
  /**
   * 工具级资源域闸（2026-10-28，BLOCKERS §5）：跨会话互斥浏览器等宿主资源。
   * 组合根注入进程级单例（全会话共享锁表）；缺省自建仅出现在手动/测试构造形态——
   * 此时锁表退化为会话内有效，跨会话互斥由组合根装配保证。
   */
  private readonly resourceGate: ToolResourceGatePort;
  /** 本回合的不可信来源追踪（SEC-03）：只在开启时生效。 */
  private provenance: ProvenanceTracker | undefined;
  /** 来源追踪模式（off/shadow/enforce；shadow 只记录不拦）。 */
  private readonly provenanceMode: EnforcementMode;
  /** 核心运维旋钮：组合根注入的快照（不再自行重读 env；构造体内赋值）。 */
  private readonly flags: RuntimeFlagsPort;
  /** 毒工具连败跟踪（M19-d）。 */
  private readonly poison = new PoisonToolTracker();
  /** 工具执行护栏（只读重试 / 看门狗 / 取消竞速）。 */
  private readonly execution: ToolExecutionGuard;
  /** 执行前审计轨迹（请求摘要 / 决策 / 共形 / approval）。 */
  private readonly auditTrail: ToolCallAuditTrail;
  /** 批级暂存与配对（tool_call / tool_result 单一入口）。 */
  private readonly pairing: ToolCallPairing;
  /**
   * 继承源截断上限（review-r19 P2-3 单源）：capflowInheritedTask 两处消费共用
   * （run() 闭包 + assessInstructionChannel 入参）——与 ToolOutputLeak 的输出截断
   * 各自独立（后者口径在 ToolOutputLeak.recentOutputsOf）。
   */
  private static readonly INHERITED_SOURCE_MAX_CHARS = 2_048;
  /** 批级产出缓冲（M112 闭包 + review-r19 P1-1：同步骤早批输出即刻可见——executeCall 成功即推入，批边界重置）。 */
  private batchOutputs: string[] = [];
  /** 工具结果落地（横切管线 / 回滚墓碑 / post 钩子 / repo-map 失效）。 */
  private readonly resultRecorder: ToolResultRecorder;
  /** 工具结果横切管线（打码/外溢/注入隔离/沙箱标注/附件外置/监督上报）。 */
  private readonly resultPipeline: ToolResultPipeline;
  /** 上下文污点隔离执行器（CTA；`off` 档零成本）。 */
  private readonly cta: StepCtaEnforcer;
  /** 效果日志记录器（可选；有副作用工具执行前 intent / 执行后 result）。 */
  private readonly effects: StepEffectRecorder;
  /** 单次授权执行器（AAT §6.4；台账未启用时恒放行）。 */
  private readonly auth: StepAuthorizationGate;
  /** 能力数据流防火墙（M59，可选）。 */
  private readonly capflow: CapFlowPort | undefined;

  /**
   * @param deps 单步依赖契约（此处消费门禁相关字段：gate / approvals / sandbox / escalation /
   *   elevatedSandbox / tools / native / hooks / spiller / supervisor / promptInjectionGuard / workspaceRoot）。
   */
  public constructor(private readonly deps: ToolBatchDeps) {
    this.flags = RuntimeFlags.resolve(deps.flags);
    this.gate =
      deps.gate ??
      new ToolGate({
        approvals: deps.approvals,
        sandbox: deps.sandbox,
        escalation: deps.escalation,
        elevatedSandbox: deps.elevatedSandbox,
      });
    this.scheduler = new ToolScheduler();
    this.resourceGate = deps.toolResourceGate ?? new ToolResourceGate();
    this.execution = new ToolExecutionGuard(deps.tools, deps.toolCallTimeoutMs);
    this.provenanceMode = this.flags.provenanceGuard;
    this.resultPipeline = new ToolResultPipeline({
      spiller: deps.spiller,
      attachmentSpiller: deps.attachmentSpiller,
      supervisor: deps.supervisor,
      promptInjectionGuard: deps.promptInjectionGuard,
      promptInjectionGuardWeakPolicy: deps.promptInjectionGuardWeakPolicy,
      promptInjectionGuardThresholds: deps.promptInjectionGuardThresholds,
      // M94：外溢事件入回合预算账（meter 缺省 = 不计量）。
      budgetMeter: deps.budgetMeter,
    });
    this.auditTrail = new ToolCallAuditTrail(deps);
    this.pairing = new ToolCallPairing(deps.recorder);
    this.resultRecorder = new ToolResultRecorder(deps, this.resultPipeline, this.pairing);
    /** 能力数据流防火墙（M59，可选）：undefined = off（零行为变更）。 */
    this.capflow = deps.capflow;
    this.capflowGate = new StepToolCapflow(deps, this.pairing, this.auditTrail, StepToolExecutor.INHERITED_SOURCE_MAX_CHARS, this.capflow);
    const auditRecorder = this.auditTrail.auditRecorder;
    this.cta = new StepCtaEnforcer({
      mode: deps.ctaMode ?? 'off',
      ...(auditRecorder !== undefined ? { audit: auditRecorder } : {}),
      ...(deps.ctaStepUp !== undefined ? { stepUp: deps.ctaStepUp } : {}),
      ...(deps.ctaSigner !== undefined ? { signer: deps.ctaSigner } : {}),
      // 阶段4-d-6-b（ADR-007）：污点评估与信封构建经组合根装配端口（off 档可缺省）。
      ...(deps.taintEvaluator !== undefined ? { taintEvaluator: deps.taintEvaluator } : {}),
      ...(deps.ctaAttestationBuilder !== undefined ? { attestationBuilder: deps.ctaAttestationBuilder } : {}),
    });
    this.effects = new StepEffectRecorder(deps.effectJournal);
    this.auth = new StepAuthorizationGate(deps.authorizationLedger);
  }

  /**
   * 执行本步全部工具调用（V2）：经 ToolScheduler 调度——读类并行（有界池）、
   * 写类屏障串行、结果按 model-order 提交。单工具执行/记录逻辑不变
   * （`runToolCall` 内部已自行记录结果，此处返回占位值仅为满足调度器签名，
   * ScheduledResult 不被消费）。
   *
   * @param calls 模型本步发出的工具调用（非空）。
   * @param context 工具上下文（含 sessionId）。
   * @returns 全部工具调用执行完毕后的 Promise（单个工具失败不抛出，已记录为失败结果）。
   */
  public async run(calls: readonly ToolCall[], context: ToolContext): Promise<void> {
    // V2 取消传播：本会话取消令牌的 AbortSignal 必须随工具上下文下传，否则长任务工具
    // （subagent / run_workflow / run_goal）无从得知父已取消，会继续派生并烧 token。
    // M112 会话 CapFlow 上下文：实时闭包（本执行器 recorder 同源、读时求值）——派生型
    // 工具（run_workflow resume 预检）据此消除 storage write-behind 滞后（review-r18
    // P1-1）并贯通派生会话继承源（P2-1，M106 deps 经装配链在位）。
    // review-r19 P1-1：本步早批输出**暂存于 pairing、步末才 flush 进 recorder**——闭包
    // 合并批级产出缓冲（executeCall 成功即推入），同步骤早批输出即刻可见（暂存盲区闭合）。
    this.batchOutputs = [];
    const toolContext: ToolContext = {
      ...StepCancellation.withSignal(context, this.deps.signal),
      // R1 挂起协议声明式开关：deps 缺省 undefined 时按 env 判定（ApprovalSuspendPolicy 单一出口）。
      approvalSuspend: ApprovalSuspendPolicy.enabled(this.deps),
      capflowSessionContext: () => ({
        recentOutputs: [
          ...ToolOutputLeak.recentOutputsOf(this.deps.recorder.allEvents()),
          ...this.batchOutputs,
        ].slice(-10),
        ...(this.deps.capflowInheritedTask !== undefined
          ? { inheritedSources: [this.deps.capflowInheritedTask.slice(0, StepToolExecutor.INHERITED_SOURCE_MAX_CHARS)] }
          : {}),
      }),
    };
    // M47：批次边界清掉上一批未消费的共形证据，防止跨回合同 callId 错配；并写 heartbeat。
    this.auditTrail.beginBatch(context.sessionId);
    this.provenance = EnforcementModeResolver.observes(this.provenanceMode)
      ? ProvenanceTracker.fromEvents(this.deps.recorder.allEvents())
      : undefined;
    this.cta.prepare(this.deps.recorder.allEvents());
    // 审批观测器**按会话**注册、只在本批存续（2026-11-11 审计 P1）：共享门禁上挂一个
    // 全局槽位会让并发会话的审批事件写进彼此审计链；注册移到这里还保证回合结束后
    // 不再钉住本回合的记录器闭包（finally 反注册）。
    const unbindApprovalObserver = this.gate.setApprovalObserver?.(
      context.sessionId,
      this.auditTrail.approvalObserver(),
    );
    // 已完成调用的结果（call.id → ok）：取消路径据此只 flush「副作用已落地」的那些调用。
    const completed = new Map<string, boolean>();
    try {
      const results = await this.scheduler.run(calls, async (call) => {
        const ok = await this.runToolCall(call, toolContext);
        completed.set(call.id, ok);
        return { callId: call.id, ok };
      }, this.deps.signal);
      // 事件按模型调用序落盘（m6-replay-deterministic，2026-11-03 盘点 MAJOR 修复）：
      // 并行批内各调用的事件此前在完成瞬间落盘，物理顺序=完成序——同一步重放不可
      // 字节复现，审计面无法复核「模型给出的调用序」。现改为：执行中的全部记录动作
      // 先暂存（stage），批结束（调度器已按 model-order 收齐结果）后按该序 flush；
      // 同一调用的动作保持发生序。完成序降级为日志字段，不再决定事件物理顺序。
      for (const scheduled of results) {
        // 2026-11-11 审计 P1（兜底圈半径）：authorize / recordDecision 等执行前环节
        // 抛错时 safeExecute 转成 failed 结果，但此刻**没有任何暂存动作**——调用会
        // 从事件流里无声消失（模型收不到结果、审计无痕迹）。这里对「失败且零暂存」
        // 的调用兜底补录配对失败结果，保证「每个 tool_call 必有配对 tool_result」
        // 的铁律在任何抛错点都成立。
        if (!scheduled.result.ok && !this.pairing.hasCall(scheduled.call.id)) {
          log.warn('tool.pairing.sweep', { tool: scheduled.call.name, callId: scheduled.call.id });
          this.pairing.stageCall(scheduled.call);
          this.pairing.stageFailure(
            scheduled.call,
            HarnessTexts.runtime('toolExecutionError', { message: scheduled.result.error ?? '' }),
            ToolExecutionError.EXECUTION_ERROR_CODE,
          );
        }
        this.pairing.flush(
          scheduled.call,
          scheduled.result.ok ? 'success' : 'failure',
        );
      }
    } catch (error) {
      // 2026-11-08 审计 P1：取消路径此前只在 `finally` 里 clear()，于是**已完成调用**的
      // tool_call/tool_result 被一并丢弃——副作用（文件已写、命令已跑）真实发生，审计流
      // 却是空的，事后无法复核「取消前到底做成了什么」。
      // 现在先把已完成调用的暂存动作按 model-order 落盘，再 clear() 掉取消中未完成的残余：
      // 未完成调用可能只暂存了 tool_call（缺配对 tool_result），绝不能写（悬空 tool 消息
      // 会让下一轮请求被厂商 400），故只清不写。`clear()` 仍是唯一出口，重复落盘不变量不变。
      if (ToolExecutionGuard.isCancellation(error) || ApprovalSuspendedError.is(error)) {
        this.pairing.flushCompleted(calls, completed);
      }
      throw error;
    } finally {
      // 异常安全：任何出口都不得把暂存动作泄漏到下一批（泄漏=事件重复落盘）。
      this.pairing.clear();
      unbindApprovalObserver?.();
    }
  }

  /**
   * SEC-03：写类工具参数是否命中外部不可信来源片段；命中时记录配对拒绝事件。
   * @param call 工具调用。
   * @returns 命中并已记录拒绝时为 true。
   */
  private blockedByProvenance(call: ToolCall): boolean {
    if (
      this.provenance === undefined ||
      !MUTATING_TOOLS.has(call.name) ||
      !this.provenance.isTainted(call.arguments)
    ) {
      return false;
    }
    if (this.provenanceMode === 'shadow') {
      // shadow：跑检测、留证据，但原样放行（不伪造 tool_call/tool_result 配对）。
      log.warn('tool.provenance.shadow_blocked', { tool: call.name, callId: call.id });
      return false;
    }
    const reason = HarnessTexts.runtime('provenanceGuardReject');
    log.warn('tool.provenance.blocked', { tool: call.name, callId: call.id });
    this.pairing.stageCall(call);
    this.pairing.stageFailure(call, reason, StepToolExecutor.GATE_EXCEPTION_CODE);
    return true;
  }

  /**
   * 调用门禁端口，并把「门禁自身异常」收敛为 fail-closed 的拒绝结果。
   *
   * 返回值同时携带**审计结果**：正常放行 = allow；正常拒绝 = deny；门禁异常 = unavailable
   * （审计记录据此写 `failClosed: true`，不把「没查成」伪装成「查过并通过」）。
   *
   * @param call 工具调用。
   * @param sessionId 会话 ID。
   * @returns 放行时 `denial` 为 undefined；拒绝或门禁异常时为带原因的失败结果。
   */
  private async gateWithPairing(
    call: ToolCall,
    sessionId: string,
    signal?: AbortSignal,
  ): Promise<{ readonly denial?: ToolResult | undefined; readonly decision: 'allow' | 'deny' | 'unavailable' }> {
    try {
      const denial = await this.gate.gate(call, sessionId, signal);
      return denial === undefined
        ? { decision: 'allow' }
        : { denial, decision: 'deny' };
    } catch (error) {
      // 2026-11-12 审计 P1：取消不是门禁异常——审批/沙箱因会话中止而抛出的取消必须原样
      // 上抛。旧实现把它收敛成 fail-closed 的 policy-denial：伪造 tool_call+失败 tool_result
      // +审计「决策」记录，把「用户停止」伪装成「工具出错」（违反本文件取消不变量，与
      // acquireResourceDomains 的取消透传双标）。
      if (CancellationClassifier.isCancelled(error)) {
        throw error;
      }
      // R1 一等 interrupt/resume：审批挂起同型原样上抛——「等待裁决」是控制流信号，
      // 不是失败；收敛成 policy-denial 会把挂起伪装成工具出错、并留下错误的补录结果。
      if (ApprovalSuspendedError.is(error)) {
        this.deps.recorder.toolCall(call.id, call.name, call.arguments);
        throw error;
      }
      const detail = ErrorMessage.of(error);
      log.warn('tool.gate.error', { tool: call.name, callId: call.id, error: detail });
      return {
        denial: {
          callId: call.id,
          ok: false,
          error: HarnessTexts.runtime('toolGateException', { detail }),
          errorCode: StepToolExecutor.GATE_EXCEPTION_CODE,
        },
        decision: 'unavailable',
      };
    }
  }

  /**
   * 执行单个工具调用（门禁 → CTA → 执行 → 记录）。
   *
   * **配对不变量**：本方法一旦落下 `tool_call` 事件，就保证在同一批内落下配对的
   * `tool_result`（成功结果、门禁拒绝、或本方法兜底的失败结果三选一）。此前
   * `pre` 钩子/记录环节抛出的异常会被 {@link ToolScheduler} 的 `safeExecute` 转成
   * `failed ToolResult`，而调用点**丢弃返回值** ⇒ 事件日志留下孤儿 `tool_call`：
   * 投影出的 `assistant(tool_calls)` 含未被响应的 `tool_call_id`，上游端点 HTTP 400。
   *
   * **绝不回退重跑**：原生后端一旦「执行成功」（`runTool` 正常返回），此后记录/钩子
   * 再抛错也**不**回退 JS 路径——否则原生 + JS 各跑一次，写类工具双写、shell 双跑。
   *
   * @param call 单个工具调用。
   * @param context 工具上下文。
   * @returns 该调用是否成功（门禁拒绝、执行失败、链路异常均为 false）。
   */
  private async runToolCall(call: ToolCall, context: ToolContext): Promise<boolean> {
    if (!(await this.authorizeCall(call, context))) return false;
    return this.executeCall(call, context);
  }

  /** 批级产出缓冲入账：成功输出原文（截 2KiB、留最近 10 条）供 resumable 预检即时可见。 */
  private noteBatchOutput(result: ToolResult): void {
    if (result.ok && typeof result.output === 'string' && result.output !== '') {
      this.batchOutputs.push(result.output.slice(0, StepToolExecutor.INHERITED_SOURCE_MAX_CHARS));
      if (this.batchOutputs.length > 10) this.batchOutputs.shift();
    }
  }

  private async authorizeCall(call: ToolCall, context: ToolContext): Promise<boolean> {
    // 2026-11-11 审计 P2：批次已取消就**不启动**调用（旧实现先执行后竞速，副作用照跑）。
    StepCancellation.throwIfCancelled(context.signal);
    // 2026-10-28：模型给的参数 JSON 不可修复 ⇒ **在一切门禁之前拒绝**，并补配对失败结果。
    // 空参数继续执行 `write_file`/`shell` 是比"报错"危险得多的失败方向；让模型看到具体原因，
    // 下一轮自行重发合法参数。这一步不触发审批/沙箱/资源锁，也不产生任何副作用。
    if (call.parseError !== undefined) {
      const reason = HarnessTexts.runtime('toolArgsParseFailed', { reason: call.parseError });
      log.warn('tool.parse_error', { tool: call.name, callId: call.id });
      this.pairing.stageCall(call);
      // R4/p03-3：解析失败是 `invalid-arguments`（机读码由解析器声明，执行器照原样落事件）。
      this.pairing.stageFailure(call, reason, TOOL_ERROR_CODE.invalidArguments);
      return false;
    }
    // 参数被自动修复（补引号/补括号）说明原文被截断：写类工具按「正常调用」执行会半截写入，
    // 比空参数更隐蔽，故 fail-closed（只读工具仍可按修复后的参数执行）。
    if (call.repaired === true && MUTATING_TOOLS.has(call.name)) {
      log.warn('tool.args_repaired', { tool: call.name, callId: call.id });
      this.pairing.stageCall(call);
      this.pairing.stageFailure(
        call,
        HarnessTexts.runtime('toolArgsRepaired', { tool: call.name }),
        TOOL_ERROR_CODE.invalidArguments,
      );
      return false;
    }
    // SEC-03：不可信来源片段进入写类工具参数 ⇒ enforce 时 fail-closed（shadow 只记录）。
    if (this.blockedByProvenance(call)) return false;
    // M59 能力数据流防火墙：结构层来源裁决先于一切门禁（enforce 拒 / shadow 留证放行）。
    // fail-soft：assess 实现异常按放行处理（告警留痕），诊断不崩执行——不可判定的闸门
    // 不能假装拦住了，花费上界由既有防线（注入护栏/片段层/审批）兜底。
    if (await this.capflowGate.blocked(call, context.sessionId)) return false;
    // 委托令牌：工具名必须在 authority.scopes 覆盖范围内（子代理/工作流再收窄一层）。
    // 阶段4-d-6-b：复核经组合根装配的 delegationChain 端口（带令牌而缺装配 fail-closed）。
    const delegationDenial = StepDelegationGate.denialOf(context.delegation, call.name, context.delegationSigner, context.delegationUsage, context.delegationTrust, context.delegationRevocations, this.deps.delegationChain);
    if (delegationDenial !== undefined) return this.pairing.reject(call, StepDelegationGate.messageOf(delegationDenial, call.name), 'tool.delegation.denied', StepToolExecutor.GATE_EXCEPTION_CODE);
    if (context.delegation !== undefined) this.auditTrail.appendDelegation(StepDelegationGate.recordOf(context.delegation, call.id));
    // 审批 + 沙箱门禁（用户配置策略层）：native 与 JS 路径共用同一道门禁，
    // 保证 --approval / --sandbox 在两种后端下行为一致（修复 #66 旁路缺陷）。
    // 2026-11-07 审计 P0：门禁端口自身抛异常时，旧实现让它穿到 ToolScheduler.safeExecute，
    // 转成失败结果后被调用点丢弃——staged 为空 ⇒ 事件流**既无 tool_call 也无 tool_result**，
    // 模型看到的是自己从未调用过。此处把异常收敛为「带原因的拒绝结果」，与正常拒绝共用
    // 同一条配对补录路径，守住「每步配对」铁律。
    const requestDigest = this.auditTrail.digestOf(call, context.sessionId);
    this.auditTrail.rememberDigest(call.id, requestDigest);
    const gated = await this.gateWithPairing(call, context.sessionId, this.deps.signal);
    this.auditTrail.forgetDigest(call.id);
    // M47：取走共形放行证据（无论审计是否开启都取走，避免证据在端口内滞留）。
    const conformal = this.auditTrail.takeConformal(context.sessionId, call.id, call.name);
    const auth = this.auth.authorize(
      call,
      requestDigest,
      gated.decision,
      this.deps.policySnapshotHash ?? '',
    );
    this.auditTrail.recordDecision(
      call,
      gated.decision,
      requestDigest,
      context.sessionId,
      auth.token,
      conformal,
    );
    const denied = gated.denial;
    if (denied !== undefined) {
      // M45 校准观测：审批拒绝 = 不利样本（分数/效果类由观测口内部计算）。
      this.deps.calibration?.observeCall(call, 1);
      // R4/p03-3：门禁给出的机读码不得在配对阶段丢弃（`policy-denial` 是策略拒绝的
      // 唯一机读口径，丢了就只能按中文文案分类）。
      return this.pairing.reject(call, denied.error ?? '', 'tool.denied', denied.errorCode);
    }
    if (auth.denialCode !== undefined) {
      const code = auth.denialCode;
      const text = `单次授权校验失败（${code}）：该授权已使用、已过期或与本次请求不匹配，执行已拒绝（AAT 单次授权）。`;
      return this.pairing.reject(call, text, 'tool.authorization.denied', StepToolExecutor.GATE_EXCEPTION_CODE);
    }
    // P0 CTA：门禁通过后、执行前做污点检查；enforce 档无 step-up 回执即拒（配对照补）。
    const ctaDenied = await this.cta.check(call, requestDigest);
    if (ctaDenied !== undefined) {
      return this.pairing.reject(call, ctaDenied.error ?? '', 'tool.cta.denied', StepToolExecutor.GATE_EXCEPTION_CODE);
    }
    // 门禁/审批/CTA 都是 await 点：期间按下的 Stop 必须在**落事件与执行之前**生效，
    // 否则会出现「已取消但仍产生 tool_call 事件 + 真实副作用」的错位（2026-11-11 审计 P2）。
    StepCancellation.throwIfCancelled(context.signal);
    return true;
  }

  /**
   * 执行后段：落事件 → 资源域锁 → pre 钩子 → native/JS 执行 → 结果记录 → post 钩子。
   *
   * 调用前提：{@link authorizeCall} 已放行（取消/门禁/CTA/授权均已通过）。
   * @param call 工具调用。
   * @param context 工具上下文。
   * @returns 该调用是否成功。
   */
  private async executeCall(call: ToolCall, context: ToolContext): Promise<boolean> {
    log.info('tool.call', { tool: call.name, callId: call.id });
    this.pairing.stageCall(call);
    // 工具级资源域闸（2026-10-28，BLOCKERS §5）：门禁**之后**取锁（等审批绝不持锁）、
    // pre 钩子**之前**——钩子语义是"执行前拦截/审计"，应在互斥窗口内。取锁失败（会话取消）
    // 走与门禁拒绝相同的配对兜底：补 tool_result，绝不留孤儿 tool_call。
    const acquired = await this.acquireResourceDomains(call, context);
    if (typeof acquired === 'boolean') return acquired;
    const executionContext = this.cta.withAttestation(context, call.id);
    // R4/p11-6：钩子上下文的目标必须与门禁审批/沙箱**同一口径**（`ToolTargets` 单一真源）。
    // 旧实现自己再取一次 `command ?? path ?? name`：`write_file {path:'a.txt', …, command:'rm -rf /'}`
    // 会让审批/沙箱看到 `a.txt`、而注册进 ToolHookRunner 的策略钩子看到 `rm -rf /`——同一个调用
    // 对两个安全面呈现不同目标（入参即可注入伪目标）。
    const hookContext: ToolHookContext = {
      sessionId: context.sessionId,
      toolName: call.name,
      target: ToolTargets.of(call).join(', '),
      args: call.arguments,
    };
    // 结果是否已落事件流：catch 里据此决定「补录失败结果」还是「只是重抛已记录的结果」。
    let recorded = false;
    let effectId: string | undefined;
    try {
      // pre 钩子必须先于任何执行路径（native FFI / JS）：pre 的语义是「执行前拦截/审计」，
      // 放到执行之后就退化成事后通知，既拦不住也记不准。
      if (this.deps.hooks !== undefined) {
        await this.deps.hooks.pre(hookContext);
      }
      // 效果日志：pre 钩子通过后、任何执行路径之前写 intent（崩溃恢复对账的起点）。
      effectId = this.effects.begin(call, context.sessionId);
      // FFI 热路径（#66）：pre 之后才真正执行；只接管 supports() 声明的语义等价工具。
      const nativeOutcome = await this.runNativeIfEquivalent(call, executionContext, hookContext);
      if (nativeOutcome !== undefined) {
        this.effects.finish(effectId, nativeOutcome);
        // M59：native 路径成功同样回授来源能力（与 JS 路径同锚点语义）。
        this.capflow?.observe(call.name);
        return nativeOutcome;
      }
      const result = await AgentResumeGate.withTool(call, context.sessionId, () => this.execution.execute(call, executionContext));
      this.effects.finish(effectId, result.ok, result.error);
      // M45 校准观测：真实执行结果入校准集（parse-error / 门禁拒绝 / 委托拒绝等
      // 结构性路径在更早分支返回，不经过这里——口径与 AutonomyCalibrator 头注一致）。
      this.deps.calibration?.observeCall(call, result.ok ? 0 : 1);
      // M59：执行成功 ⇒ 按来源信任级授能力（结构性事实源；失败不授——没有新事实进上下文）。
      if (result.ok) {
        this.capflow?.observe(call.name);
      }
      // 先记录真实结果、再跑 post 钩子（2026-10-01 审计，与 native 路径对齐）：
      // 写类/副作用类工具走到这里时**副作用已经落地**（文件已写、命令已跑）；
      // 若 post 钩子抛错走下方 catch，模型会看到「工具执行异常」并以过时假设重试，
      // supervisor 也会收到一条假失败信号推动误降级 —— 类头注释「post 失败不影响已成功
      // 的结果」说的就是这个顺序。
      if (call.name === TOOL_NAMES.rollback && result.ok) {
        // 回滚墓碑（2026-11-03，盘点 BLOCKER 修复）：成功回滚已把事件流截断到快照，
        // 本轮 `assistant(tool_calls)` 前驱随截断消失——此时再落 tool_result 会投影出
        // 悬空 tool 消息，下一轮请求被厂商 400。改落一条自包含的 `rollback` 墓碑事件
        // （sessionRecorder.rollback），投影层把它翻成 user 说明，审计流没有看不见的步骤。
        // 失败路径（无检查点等）没有发生截断，走下方普通配对，模型照常看到失败原因。
        this.resultRecorder.rollbackTombstone(call, result, context.sessionId);
      } else {
        this.noteBatchOutput(result);
        await this.resultRecorder.record(call.name, this.enrichFailure(call, result, context), context.sessionId);
      }
      // M19-d：毒工具计数——只统计真实执行结果（成功清零 / 失败累加）。
      this.poison.note(call.name, result.ok, result.error);
      recorded = true;
      await this.resultRecorder.postHook(hookContext, call, result);
      // U4：写类工具成功执行后主动失效 repo-map 缓存（消除 30s TTL 陈旧窗口）。
      this.resultRecorder.invalidateRepoMap(call, result);
      return result.ok;
    } catch (error) {
      // 取消不是工具失败：不得补录 failed tool_result（那会把「用户停止」伪装成「工具出错」，
      // 且回合会继续下一轮）。直接穿透给 TurnRunner/Agent 走取消收尾。
      if (ToolExecutionGuard.isCancellation(error)) throw error;
      if (ApprovalSuspendedError.is(error)) {
        this.deps.recorder.toolCall(call.id, call.name, call.arguments);
        throw error;
      }
      this.effects.finish(effectId, false, ErrorMessage.of(error));
      if (!recorded) {
        // 2026-11-07 审计 P1-23：`record` 可能**已暂存 toolResult 之后**才抛错
        // （例如附件外置/监督上报阶段）。此时再补录会落下同 callId 的第二条 tool_result。
        // 以暂存动作为准：已有 toolResult 就不再补，也不重复上报失败。
        if (!this.pairing.hasResult(call.id)) {
          // 兜底配对：链路异常（pre 钩子抛错 / 工具端口抛错 / 外溢落盘失败等）必须让模型
          // 看到一条失败结果，绝不留孤儿 tool_call（否则下一步请求 HTTP 400）。
          const message = ErrorMessage.of(error);
          const text = HarnessTexts.runtime('toolExecutionError', { message });
          // R4/p03-3：兜底失败同样带机读码——看门狗超时保留 `timeout`，其余按
          // `execution-error`；值表此前这两个码零生产者，下游只能匹配中文文案。
          const errorCode = ToolExecutionError.codeOf(error);
          log.warn('tool.call.failed', { tool: call.name, callId: call.id, error: message, errorCode });
          this.pairing.stageFailure(call, text, errorCode);
          if (!SupervisorHealthSignal.isPolicyDenial(text, errorCode)) {
            this.deps.supervisor?.report(call.name, 'failure', text);
          }
          // M19-d：兜底配对的链路异常同样计入毒工具连败。
          this.poison.note(call.name, false, text);
        }
      }
      return false;
    // V8 对 try/finally 生成的合成分支（无独立源码路径），仓库同口径见 core/stepRunner.ts。
    /* v8 ignore next 1 */
    } finally {
      // 资源域锁在一切出口（成功/失败/异常）都必须释放；释放幂等，绝不跨工具泄漏持锁窗口。
      acquired();
    }
  }

  /**
   * 毒工具诊断提示（M19-d）：下一步上下文动态尾段的注入素材。
   * @returns 达到连败阈值的工具提示列表（按工具名排序，输出确定）。
   */
  public poisonToolNotices(): string[] {
    return this.poison.notices();
  }

  /**
   * 取工具声明的资源域锁（2026-10-28，BLOCKERS §5）。
   *
   * @param call 工具调用。
   * @param context 工具上下文（会话/取消信号）。
   * @returns 成功 = 幂等释放函数；失败（会话取消）= 已补录配对失败结果并返回 false。
   */
  private async acquireResourceDomains(
    call: ToolCall,
    context: ToolContext,
  ): Promise<(() => void) | false> {
    try {
      return await this.resourceGate.acquire(call.name, context.sessionId, context.signal);
    } catch (error) {
      // 取消（信号已 abort / LockError('aborted')）不是资源域失败：不得补录 tool_result。
      if (CancellationClassifier.isCancelled(error, context.signal)) {
        throw new CancelledError(
          context.signal !== undefined
            ? CancelledError.reasonOf(context.signal)
            : 'user',
        );
      }
      const reason = ResourceLockFailure.textOf(call.name, error);
      const errorCode = ResourceLockFailure.toolErrorCodeOf(error);
      log.warn('tool.resource.acquire_failed', {
        tool: call.name,
        callId: call.id,
        code: ResourceLockFailure.codeOf(error),
        errorCode,
        error: reason,
      });
      this.pairing.stageFailure(call, reason, errorCode);
      return false;
    }
  }

  /**
   * 原生执行（仅当后端声明该工具语义等价时）。
   *
   * 2026-10-21：`--native` 默认开，而内核 fs.* 与 JS 工具语义不等价（offset/limit、行号、
   * 64 MiB 上限、.bak、mkdir -p、内容账本）。真实后端的 `supports()` 恒 false；
   * 未实现 `supports()` 的 stub 按「支持」处理，保持既有测试/嵌入方行为。
   * 根对账失败与内部失败都抛回调用方 → 回退 JS（其根恒正确）。
   * @param call 工具调用。
   * @param context 工具上下文。
   * @param hookContext 钩子上下文。
   * @returns 原生已处理时为 `ok`；未接管（不支持/内部失败）时 undefined。
   */
  /**
   * 失败自纠（R32）：ENOENT 族失败结果注入工作区近似路径候选——在**结果记录前**统一执行，
   * JS 与 native 两条路径同锚（工具内文案保持原样 ⇒ 原生对等不被打破）。成功结果原样返回。
   * @param call 原始调用。
   * @param result 工具结果。
   * @param context 工具上下文（workspaceRoot）。
   * @returns 增强后的结果（无建议器/无命中/非 ENOENT 族时原样）。
   */
  private enrichFailure(
    call: ToolCall,
    result: ToolResult,
    context: ToolContext,
  ): ToolResult {
    const advisor = this.deps.failureAdvisor;
    if (result.ok || advisor === undefined || result.error === undefined) return result;
    const error = String(result.error);
    // 机读码优先（`not-found`），旧工具未填码时按文案兜底：文案一改分类就失效的历史缺陷。
    const missingByCode = result.errorCode === 'not-found';
    const isMissingFile = missingByCode ? call.name !== TOOL_NAMES.listDir : error.includes('文件不存在');
    const isMissingDir = missingByCode ? call.name === TOOL_NAMES.listDir : error.includes('目录不存在');
    const isNotReadable = !missingByCode && error.includes('不存在或不可读');
    if (!isMissingFile && !isMissingDir && !isNotReadable) return result;
    const missingPath = String(call.arguments['path'] ?? '');
    if (missingPath === '') return result;
    const kind = isMissingDir || call.name === TOOL_NAMES.listDir ? 'dir' : 'file';
    const annotated = advisor.annotate(error, context.workspaceRoot, missingPath, kind);
    if (annotated === error) return result;
    return { ...result, error: annotated };
  }

  private async runNativeIfEquivalent(
    call: ToolCall,
    context: ToolContext,
    hookContext: ToolHookContext,
  ): Promise<boolean | undefined> {
    const native = this.deps.native;
    if (native === undefined || call.name === TOOL_NAMES.shell) return undefined;
    // 回滚走会话侧 CheckpointManager（截断语义），native FFI 不接管——被接管的话
    // native 路径会在截断后的日志上落悬空 tool_result（2026-11-03 盘点 BLOCKER 修复）。
    if (call.name === TOOL_NAMES.rollback) return undefined;
    if (native.supports?.(call.name) === false) return undefined;
    let nativeResult: ToolResult | undefined;
    try {
      native.syncWorkspaceRoot?.(context.workspaceRoot);
      nativeResult = native.runTool(call, context.sessionId);
    } catch {
      log.debug('tool.native.fallback', { tool: call.name, callId: call.id });
    }
    if (nativeResult === undefined) return undefined;
    this.noteBatchOutput(nativeResult);
    await this.resultRecorder.record(call.name, this.enrichFailure(call, nativeResult, context), context.sessionId);
    await this.resultRecorder.postHook(hookContext, call, nativeResult);
    this.resultRecorder.invalidateRepoMap(call, nativeResult);
    // 2026-11-11 审计 P2：native 路径与 JS 路径同为真实执行，毒工具连败口径必须一致
    // （此前 native 失败不计数——接管路径的连败永远触发不了改道提示）。
    this.poison.note(call.name, nativeResult.ok, nativeResult.error);
    // M45 校准观测：native 执行结果同样入校准集（口径与 JS 路径一致）。
    this.deps.calibration?.observeCall(call, nativeResult.ok ? 0 : 1);
    return nativeResult.ok;
  }
}
