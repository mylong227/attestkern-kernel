import { ErrorMessage } from '../util/errorMessage.ts';
import { CancellationClassifier } from '../util/cancellationClassifier.ts';
import { HarnessTexts } from '../util/harnessTexts.ts';
import { ToolGate, MUTATING_TOOLS } from './toolGate.ts';
import { ToolTargets } from './toolTargets.ts';
import { ToolOutputLeak } from './loop/toolOutputLeak.ts';
import type { ToolGatePort } from '../../contracts/ports/runtime/toolGatePort.ts';
import type { ToolResourceGatePort } from '../../contracts/ports/runtime/toolResourceGatePort.ts';
import { ToolResourceGate } from './toolResourceGate.ts';
import { LockError } from '../util/concurrency/lockError.ts';
import { ToolScheduler } from './loop/toolScheduler.ts';
import { CancelledError } from './loop/cancelledError.ts';
import { ToolExecutionGuard } from './loop/toolExecutionGuard.ts';
import { ToolResultPipeline } from './loop/toolResultPipeline.ts';
import { EnforcementModeResolver, type EnforcementMode } from '../security/enforcementModeResolver.ts';
import { ProvenanceTracker } from '../security/provenanceTracker.ts';
import { StepCtaEnforcer } from './loop/stepCtaEnforcer.ts';
import { StepEffectRecorder } from './loop/stepEffectRecorder.ts';
import { PoisonToolTracker } from './loop/poisonToolTracker.ts';
import { StepAuthorizationGate } from './loop/stepAuthorizationGate.ts';
import { StepDelegationGate } from './loop/stepDelegationGate.ts';
import { StepCancellation } from './loop/stepCancellation.ts';
import { ToolCallAuditTrail } from './loop/toolCallAuditTrail.ts';
import { ToolCallPairing } from './loop/toolCallPairing.ts';
import { ToolResultRecorder, type ToolHookContext } from './loop/toolResultRecorder.ts';
import { SupervisorHealthSignal } from '../supervisor/supervisorHealthSignal.ts';
import { RuntimeFlags } from './runtimeFlags.ts';
import { IN_PROCESS_DERIVED_TOOL_NAMES, TOOL_NAMES } from '../../contracts/ports/tool/toolNames.ts';
import { log } from '../util/logger.ts';
import type { ToolContext, ToolCall, ToolResult } from '../../contracts/ports/tool/tool.ts';
import type { StepRunnerDeps } from './stepTypes.ts';
import type { CapFlowPort, CapFlowDecision } from '../../contracts/ports/security/capflow.ts';

/**
 * 单步「工具执行」协作者（从 `StepRunner` 按职责缝抽出，P6.3 上帝类收口）。
 *
 * 职责单一：把模型本步发出的工具调用，按
 * **门禁 → pre 钩子 → （native FFI | JS）执行 → post 钩子 → 结果记录** 的固定链路落地。
 *
 * 四条不可动的行为约束（抽类时逐字保留，均有实测背景）：
 *  1. `pre` 钩子必须先于任何执行路径——放到执行之后会退化为事后通知，既拦不住也记不准；
 *  2. 工具链路任何环节抛错都**绝不回退重跑**（原生已执行成功后再回退 JS 会双写），
 *     且必须**补录失败 tool_result**——见 {@link StepToolExecutor.runToolCall}；
 *  3. native 路径与 JS 路径的「记录 / post 钩子」顺序不同（native 先记录后 post、
 *     JS 先 post 后记录），且写类工具成功后都要失效 repo-map 缓存；
 *  4. 每个 `tool_call` 事件都必须在同一批内落下配对的 `tool_result`——
 *     缺一条就会投影出「未被 `tool` 消息响应的 `assistant(tool_calls)`」，上游
 *     OpenAI/DeepSeek 兼容端点直接 HTTP 400（wire 层硬要求）。
 *
 * 2026-11-14 上帝类收口：审计轨迹（请求摘要/决策/共形/approval）→ `ToolCallAuditTrail`，
 * 暂存与配对 → `ToolCallPairing`，结果落地（管线/墓碑/post/repo-map）→ `ToolResultRecorder`；
 * 本类只保留编排与门禁/执行语义。
 */
export class StepToolExecutor {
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
  /** 核心运维开关。 */
  private readonly flags = RuntimeFlags.fromProcess();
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
  public constructor(private readonly deps: StepRunnerDeps) {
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
    const auditRecorder = this.auditTrail.auditRecorder;
    this.cta = new StepCtaEnforcer({
      mode: deps.ctaMode ?? 'off',
      ...(auditRecorder !== undefined ? { audit: auditRecorder } : {}),
      ...(deps.ctaStepUp !== undefined ? { stepUp: deps.ctaStepUp } : {}),
      ...(deps.ctaSigner !== undefined ? { signer: deps.ctaSigner } : {}),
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
      if (ToolExecutionGuard.isCancellation(error)) {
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
    this.pairing.stageFailure(call, reason);
    return true;
  }

  /**
   * 能力数据流评估（M59/M99）：三态——
   *  - deny 规则命中（enforce）⇒ staged 配对拒绝（CAPFLOW_DENIED）并返回 true；
   *  - require-approval 规则命中（enforce，M99 确认门）⇒ 走审批端口：allow 放行 /
   *    deny staged 拒绝（CAPFLOW_APPROVAL_DENIED）；审批端口异常同样 fail-closed 拒绝
   *    （确认门不能因端口故障静默放行）；
   *  - shadow 命中 ⇒ log 留证并放行；未命中/异常 ⇒ 放行。
   * @param call 待执行调用。
   * @param sessionId 会话 id（审批请求与摘要绑定用）。
   * @returns 已拒绝为 true（调用方直接返回 false，不再走后续门禁）。
   */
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

  /**
   * 派生调用的指令信道文本提取（M108 扩面的单一真源）：按工具取自由文本——
   * subagent=task / run_goal=goal / run_workflow=spec.steps[].prompt 逐条；
   * run_plan 无逐调用文本（执行器层无逐调用自由文本可查，仅 stamp，继承源经
   * WorkflowRunner 覆盖；resume 续跑档 prompts 在存档内不在本次实参，CFI 盲区
   * 已登记 review-r17 P2-1）。
   *
   * 强转语义**必须镜像工具层**（review-r17 P1-1）：工具层对 task/goal 用 `String()`
   * 强转、workflow 的 prompt 经模板插值同型强转——提取器若按 typeof-string 严格过滤，
   * 非字符串实参（数组/数字）会整段绕过 CFI 而工具层照常执行。
   * @param call 派生型工具调用。
   * @returns 指令信道文本列表（空 = 无从泄漏）。
   */
  private static derivedTextsOf(call: ToolCall): readonly string[] {
    const args = call.arguments;
    if (call.name === TOOL_NAMES.subagent) {
      const task = StepToolExecutor.coercedTextOf(args['task'])?.trim();
      return task === undefined || task === '' ? [] : [task];
    }
    if (call.name === TOOL_NAMES.runGoal) {
      const goal = StepToolExecutor.coercedTextOf(args['goal'])?.trim();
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
        const prompt = StepToolExecutor.coercedTextOf((step as { prompt?: unknown }).prompt);
        if (prompt !== undefined && prompt !== '') texts.push(prompt);
      }
      return texts;
    }
    return [];
  }

  /**
   * 工具层同款字符串强转（review-r17 P1-1）：`undefined`/`null` ⇒ 无文本（不查）；
   * 其余（字符串/数组/数字/对象）⇒ `String()` 强转——与 subagentTool/runGoalTool/
   * workflowRunner 模板插值的实际执行文本逐字节一致。
   * @param value 实参原值。
   * @returns 强转文本；无实参为 undefined。
   */
  private static coercedTextOf(value: unknown): string | undefined {
    if (value === undefined || value === null) return undefined;
    return String(value);
  }

  /**
   * M103/M108 指令信道完整性（派生型调用专用）：取本回合最近工具结果原文喂给
   * `assessInstructionChannel`；enforce 命中 ⇒ staged 拒绝（CAPFLOW_CFI_DENIED），
   * shadow 留证放行。fail-soft：评估/取文异常按放行（与 assessCapflow 同款口径）。
   * @param call 派生型工具调用。
   * @param sessionId 会话 id。
   * @param task 指令信道文本（{@link derivedTextsOf} 产出之一）。
   * @returns 已拒绝为 true。
   */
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
          ? { inheritedSources: [this.deps.capflowInheritedTask.slice(0, StepToolExecutor.INHERITED_SOURCE_MAX_CHARS)] }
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

  /**
   * M99 确认门执行：审批请求（真实 target + callId/args 随上行，`source: 'capflow-confirm'`
   * 供缓存旁路）→ allow 放行 / deny 或端口异常拒绝。
   *
   * review-r14 修正：target 用与门禁**同一口径**的真实目标（`ToolTargets.of`）——策略句
   * 会让 RuleApproval 命令条件规则系统性失配（用户 allow 清单被静默否决）；capflow 上下文
   * 经 `source` 标注与结构化日志承载。请求/答复都经 `ToolApprovalEvent` 通道进审批审计
   * （摘要 remember/forget 用 try/finally 配对，防 observer 异常泄漏条目——P2-2）。
   * @param call 待执行调用。
   * @param sessionId 会话 id。
   * @param decision capflow 命中决策（ruleId 进审计 reason）。
   * @returns 已拒绝为 true。
   */
  private async confirmCapflow(
    call: ToolCall,
    sessionId: string,
    decision: CapFlowDecision,
  ): Promise<boolean> {
    const observer = this.auditTrail.approvalObserver();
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
        const verdict = await this.deps.approvals.decide({
          sessionId,
          callId: call.id,
          toolName: call.name,
          target,
          args: call.arguments,
          source: 'capflow-confirm',
        });
        approved = verdict === 'allow';
      } catch (error) {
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
  ): Promise<{ readonly denial?: ToolResult | undefined; readonly decision: 'allow' | 'deny' | 'unavailable' }> {
    try {
      const denial = await this.gate.gate(call, sessionId);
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
      const detail = ErrorMessage.of(error);
      log.warn('tool.gate.error', { tool: call.name, callId: call.id, error: detail });
      return {
        denial: {
          callId: call.id,
          ok: false,
          error: HarnessTexts.runtime('toolGateException', { detail }),
          errorCode: 'policy-denial',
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

  /**
   * 执行前段：解析错误 / 来源追踪 / CapFlow / 委托 / 门禁 / 授权 / 决策记录 / CTA。
   *
   * 这一段全是「不产生工具副作用」的判定与取证；返回 true 才进入 {@link executeCall}。
   * @param call 工具调用。
   * @param context 工具上下文。
   * @returns 允许继续执行为 true。
   */
  /**
   * 批级产出缓冲入账（review-r19 P1-1）：成功工具的输出原文（截 2KiB、保序留最近 10 条）
   * 推入 batchOutputs——M112 实时闭包合并读，**同步骤早批输出对 resume 预检即刻可见**
   * （暂存盲区闭合：tool_result 在 pairing 暂存、步末才 flush 进 recorder）。注：此处为
   * 管线前原文（保守方向——比对集略宽于模型实际所见，over-inclusive）。
   * @param result 执行结果。
   * @returns 无返回值。
   */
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
      this.pairing.stageFailure(call, reason);
      return false;
    }
    // SEC-03：不可信来源片段进入写类工具参数 ⇒ enforce 时 fail-closed（shadow 只记录）。
    if (this.blockedByProvenance(call)) return false;
    // M59 能力数据流防火墙：结构层来源裁决先于一切门禁（enforce 拒 / shadow 留证放行）。
    // fail-soft：assess 实现异常按放行处理（告警留痕），诊断不崩执行——不可判定的闸门
    // 不能假装拦住了，花费上界由既有防线（注入护栏/片段层/审批）兜底。
    if (this.capflow !== undefined) {
      if (await this.assessCapflow(call, context.sessionId)) return false;
      // M108 全派生边执法（R17 收口 review-r16 P1-1）：进程内派生入口
      // （IN_PROCESS_DERIVED_TOOL_NAMES，单一真源）统一三面——CFI（指令信道文本逐条
      // 查）/ stamp（继承标记）/ 继承源透传（各工具运行时装配，见 runGoalTool /
      // workflowRunner）。delegate 外部 worker 豁免（出内核进程，无进程内子会话可标）。
      if (IN_PROCESS_DERIVED_TOOL_NAMES.has(call.name)) {
        // M103/M108 指令信道完整性：派生调用的自由文本（task/goal/spec 步骤 prompts）
        // 携带本会话工具输出 verbatim 片段 ⇒ boundary laundering，enforce 拒 / shadow
        // 留证。逐条查，首条命中即拒（可选端口方法——第三方实现省略时零行为）。
        if (this.capflow.assessInstructionChannel !== undefined) {
          for (const text of StepToolExecutor.derivedTextsOf(call)) {
            if (await this.assessInstructionChannel(call, context.sessionId, text)) return false;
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
    }
    // 委托令牌：工具名必须在 authority.scopes 覆盖范围内（子代理/工作流再收窄一层）。
    const delegationDenial = StepDelegationGate.denialOf(context.delegation, call.name, context.delegationSigner, context.delegationUsage, context.delegationTrust, context.delegationRevocations);
    if (delegationDenial !== undefined) return this.pairing.reject(call, StepDelegationGate.messageOf(delegationDenial, call.name), 'tool.delegation.denied');
    if (context.delegation !== undefined) this.auditTrail.appendDelegation(StepDelegationGate.recordOf(context.delegation, call.id));
    // 审批 + 沙箱门禁（用户配置策略层）：native 与 JS 路径共用同一道门禁，
    // 保证 --approval / --sandbox 在两种后端下行为一致（修复 #66 旁路缺陷）。
    //
    // 2026-11-07 审计 P0：门禁端口自身抛异常时，旧实现让它穿到 ToolScheduler.safeExecute，
    // 转成失败结果后被调用点丢弃——staged 为空 ⇒ 事件流**既无 tool_call 也无 tool_result**，
    // 模型看到的是自己从未调用过。此处把异常收敛为「带原因的拒绝结果」，与正常拒绝共用
    // 同一条配对补录路径，守住「每步配对」铁律。
    const requestDigest = this.auditTrail.digestOf(call, context.sessionId);
    this.auditTrail.rememberDigest(call.id, requestDigest);
    const gated = await this.gateWithPairing(call, context.sessionId);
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
      return this.pairing.reject(call, denied.error ?? '', 'tool.denied');
    }
    if (auth.denialCode !== undefined) {
      const code = auth.denialCode;
      const text = `单次授权校验失败（${code}）：该授权已使用、已过期或与本次请求不匹配，执行已拒绝（AAT 单次授权）。`;
      return this.pairing.reject(call, text, 'tool.authorization.denied');
    }
    // P0 CTA：门禁通过后、执行前做污点检查；enforce 档无 step-up 回执即拒（配对照补）。
    const ctaDenied = await this.cta.check(call, requestDigest);
    if (ctaDenied !== undefined) {
      return this.pairing.reject(call, ctaDenied.error ?? '', 'tool.cta.denied');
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
    const hookContext: ToolHookContext = {
      sessionId: context.sessionId,
      toolName: call.name,
      target: this.targetOf(call),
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
      const result = await this.execution.execute(call, executionContext);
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
        await this.resultRecorder.record(call.name, result, context.sessionId);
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
          log.warn('tool.call.failed', { tool: call.name, callId: call.id, error: message });
          this.pairing.stageFailure(call, text);
          if (!SupervisorHealthSignal.isPolicyDenial(text, 'execution-error')) {
            this.deps.supervisor?.report(call.name, 'failure', text);
          }
          // M19-d：兜底配对的链路异常同样计入毒工具连败。
          this.poison.note(call.name, false, text);
        }
      }
      return false;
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
      const reason =
        error instanceof LockError
          ? HarnessTexts.runtime('resourceLockCancelled', { tool: call.name, message: error.message })
          : HarnessTexts.runtime('resourceLockFailed', {
              tool: call.name,
              error: ErrorMessage.of(error),
            });
      log.warn('tool.resource.acquire_failed', { tool: call.name, callId: call.id, error: reason });
      this.pairing.stageFailure(call, reason);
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
      nativeResult = native.runTool(call);
    } catch {
      log.debug('tool.native.fallback', { tool: call.name, callId: call.id });
    }
    if (nativeResult === undefined) return undefined;
    this.noteBatchOutput(nativeResult);
    await this.resultRecorder.record(call.name, nativeResult, context.sessionId);
    await this.resultRecorder.postHook(hookContext, call, nativeResult);
    this.resultRecorder.invalidateRepoMap(call, nativeResult);
    // 2026-11-11 审计 P2：native 路径与 JS 路径同为真实执行，毒工具连败口径必须一致
    // （此前 native 失败不计数——接管路径的连败永远触发不了改道提示）。
    this.poison.note(call.name, nativeResult.ok, nativeResult.error);
    // M45 校准观测：native 执行结果同样入校准集（口径与 JS 路径一致）。
    this.deps.calibration?.observeCall(call, nativeResult.ok ? 0 : 1);
    return nativeResult.ok;
  }

  /**
   * 提取动作目标（用于钩子/记录）。
   *
   * @param call 工具调用。
   * @returns command → path → 工具名 的优先顺序取值。
   */
  private targetOf(call: ToolCall): string {
    return String(call.arguments['command'] ?? call.arguments['path'] ?? call.name);
  }
}
