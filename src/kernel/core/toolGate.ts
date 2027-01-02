import type { ApprovalPort } from '../../contracts/ports/runtime/approval/approvalPort.ts';
import type { ApprovalDecision } from '../../contracts/ports/runtime/approval/approvalDecision.ts';
import type { ApprovalRequest } from '../../contracts/ports/runtime/approval/approvalRequest.ts';
import type { HostLogger } from '../../contracts/ports/host/hostLogger.ts';
import type { EscalationPort } from '../../contracts/ports/runtime/escalation/escalationPort.ts';
import type { PlanPort } from '../../contracts/ports/runtime/plan/planPort.ts';
import type { SandboxAction } from '../../contracts/ports/runtime/sandbox/sandboxAction.ts';
import type { SandboxDecision } from '../../contracts/ports/runtime/sandbox/sandboxDecision.ts';
import type { SandboxPort } from '../../contracts/ports/runtime/sandbox/sandboxPort.ts';
import type { SupervisorPort } from '../../contracts/ports/runtime/supervisor/supervisorPort.ts';
import type { ToolApprovalEvent, ToolGatePort } from '../../contracts/ports/runtime/toolGatePort.ts';
import type { RolePolicyPort } from '../../contracts/ports/security/rolePolicy/rolePolicyPort.ts';
import type { SkillPreapprovalPort } from '../../contracts/ports/security/skillPreapprovalPort.ts';
import type { ToolIntent } from '../../contracts/ports/security/toolIntent/toolIntent.ts';
import type { ToolCall } from '../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolResult } from '../../contracts/ports/tool/tool/toolResult.ts';
import { ApprovalTimeout } from './approvalTimeout.ts';
import { StepCancellation } from '../../foundation/stepCancellation.ts';
import { ApprovalSuspendedError } from '../../contracts/errors/approvalSuspendedError.ts';
import { PendingRequestFactory } from './pendingRequestFactory.ts';
import { AgentResumeGate } from './agent/agentResumeGate.ts';
import { MUTATING_TOOL_NAMES, TOOL_NAMES } from '../../contracts/ports/tool/toolNames.ts';

export { ApprovalSuspendedError } from '../../contracts/errors/approvalSuspendedError.ts';
import type { ToolIntentPolicyPort } from '../../contracts/ports/security/toolIntent/toolIntentPolicyPort.ts';
import type { ToolGateOptions } from "./toolGate/toolGateOptions.ts";
import { ToolTargets } from './toolTargets.ts';
import type { AuthZenPolicyEvaluator } from '../../contracts/ports/security/authzen/authZenPolicyEvaluator.ts';
import { AuthZenToolRequestBuilder } from './authZenToolRequestBuilder.ts';

/** 提权沙箱缺省 fail-closed：未注入 elevatedSandbox 时一律拒绝升级（防止提权重试变沙箱绕过）。 */
export const FAIL_CLOSED_ELEVATED_SANDBOX: SandboxPort = {
  name: 'elevated-fail-closed',
  async check(_action: SandboxAction): Promise<SandboxDecision> {
    return {
      allowed: false,
      reason: `平台不支持的沙箱后端: 提权沙箱未注入，默认 fail-closed 拒绝升级`,
      category: 'os',
    };
  },
};

/**
 * @beta
 * 写类工具（单一口径）：会改动工作区/持久状态、plan 模式必拦、安全模式必否、不得与只读并行。
 * 集合内容在 `ports/tool/toolNames.ts`（工具名单一来源），此处保留导出名与形态。
 */
export const MUTATING_TOOLS: ReadonlySet<string> = new Set<string>(MUTATING_TOOL_NAMES);

/** @beta 明确会写工作区、需立即失效 repo-map 缓存的工具（shell 等交给 fs.watch/TTL 兜底）。 */
export const REPO_MAP_INVALIDATING_TOOLS: ReadonlySet<string> = new Set<string>([
  TOOL_NAMES.writeFile,
  TOOL_NAMES.edit,
  TOOL_NAMES.applyPatch,
  TOOL_NAMES.patchCandidates,
  // 回滚会把工作区文件还原到检查点 ⇒ 必须立即复核。
  TOOL_NAMES.rollback,
]);
export type { ToolGateOptions } from "./toolGate/toolGateOptions.ts";

/**
 * @beta
 * 工具门禁：审批 + 沙箱 + 计划态三道门禁统一裁决（fail-closed，任意拒绝即拦截）。
 */
export class ToolGate implements ToolGatePort {
  /** 每动作意图策略（阶段4-d-7：组合根注入，缺省 shadow 端口）。 */
  private readonly intentPolicy: ToolIntentPolicyPort;
  /** 审批端口（策略层裁决）。 */
  private readonly approvals: ApprovalPort;
  /** 基础沙箱端口（OS 层能力裁决）。 */
  private readonly sandbox: SandboxPort;
  /** 计划端口（可选）。 */
  private readonly plan: PlanPort | undefined;
  /** 是否处于计划模式。 */
  private readonly planMode: boolean;
  /** 升级审批端口（可选）。 */
  private readonly escalation: EscalationPort | undefined;
  /** 提权后的复核沙箱（恒有值：缺省为 fail-closed 实现）。 */
  private readonly elevatedSandbox: SandboxPort;
  /** 监督内核（可选）。 */
  private readonly supervisor: SupervisorPort | undefined;
  /** 角色策略（可选）。 */
  private readonly rolePolicy: RolePolicyPort | undefined;
  /** 当前角色名（可选）。 */
  private readonly role: string | undefined;
  /**
   * 审批等待上限（毫秒，<=0 关闭）：端口不回即按拒绝处理，避免回合永久挂起。
   *
   * 公开只读（R4/p11-4）：CapFlow 确认门与门禁审批必须读**同一份**配置——确认门拿着
   * 硬编码的 5 分钟就会与嵌入方配的超时（含 0 = 只等人）漂移。经 `ToolGatePort` 暴露，
   * 确认门按端口取值，第三方门禁实现不声明时回落库级默认。
   */
  public readonly approvalTimeoutMs: number;
  /** 审批等待超时的处置：'deny'（缺省，fail-closed 拒绝）或 'suspend'（抛挂起异常）。 */
  private readonly onApprovalTimeout: 'deny' | 'suspend';
  /** 挂起审批的恢复有效期（毫秒；<=0 不设有效期）。 */
  private readonly approvalResumeTtlMs: number;
  /**
   * 技能预授权（R7，可选）：受信技能声明的 `allowed-tools` 免人工审批。
   *
   * 只替代**人工审批**这一道：角色 / 计划态 / 沙箱裁决在其之前/之后照常执行，
   * 且每次放行都记一条 `preapproved-by-skill:*` 审计（归因可查）。
   */
  private readonly skillPreapproval: SkillPreapprovalPort | undefined;
  /** AuthZEN 策略组合器（可选）：deny/ask 一律拒绝，permit 仍继续走内置审批/沙箱/计划门禁。 */
  private readonly authZenPolicy: AuthZenPolicyEvaluator | undefined;
  /** 审批等待上限缺省值：5 分钟（人机交互的合理上界，超时按 fail-closed 拒绝）。 */
  private static readonly DEFAULT_APPROVAL_TIMEOUT_MS = ApprovalTimeout.DEFAULT_MS;
  /** 挂起审批恢复有效期缺省值：24h（SA-02，人处理审批的合理窗口）。 */
  private static readonly DEFAULT_APPROVAL_RESUME_TTL_MS = 86_400_000;
  /**
   * 审批观测器（AAT approval 记录生产者；**按会话**分桶）。
   *
   * 为什么必须分桶（2026-11-11 审计 P1）：本门禁是 runtime 级单实例，被同进程所有会话共享；
   * 旧实现只有一个槽位，每个回合的 `StepToolExecutor` 构造时覆盖它。两个会话并发时，
   * A 的审批事件会写进 B 的审计链（含 A 的工具名/目标路径/命令），而 A 自己的审计反而缺证据
   * ——既是跨会话数据泄漏，也是审计伪证。键是会话 id：事件只投递给发起它的会话。
   */
  private readonly approvalObservers = new Map<string, (event: ToolApprovalEvent) => void>();

  /**
   * @param options 门禁装配项（审批 / 沙箱 / 计划 / 升级 / 监督 / 角色）。
   */
  public constructor(
    options: ToolGateOptions & { readonly intentPolicy: ToolIntentPolicyPort },
    private readonly diagnostics: Pick<HostLogger, 'warn'>,
  ) {
    this.approvals = options.approvals;
    this.sandbox = options.sandbox;
    this.plan = options.plan;
    this.planMode = options.planMode === true;
    this.escalation = options.escalation;
    this.elevatedSandbox = options.elevatedSandbox ?? FAIL_CLOSED_ELEVATED_SANDBOX;
    this.supervisor = options.supervisor;
    this.rolePolicy = options.rolePolicy;
    this.role = options.role;
    this.approvalTimeoutMs = options.approvalTimeoutMs ?? ToolGate.DEFAULT_APPROVAL_TIMEOUT_MS;
    this.onApprovalTimeout = options.onApprovalTimeout ?? 'deny';
    this.approvalResumeTtlMs = options.approvalResumeTtlMs ?? ToolGate.DEFAULT_APPROVAL_RESUME_TTL_MS;
    this.skillPreapproval = options.skillPreapproval;
    this.authZenPolicy = options.authZenPolicy;
    this.intentPolicy = options.intentPolicy;
  }

  /**
   * 注册**按会话**的审批观测器（AAT approval 记录生产者）。
   *
   * 事件只投递给同 sessionId 的观察者；返回值用于回合收尾反注册（共享门禁不得钉住旧回合
   * 的记录器闭包）。同会话重复注册以后者为准，先注册者的反注册函数不会误删后来者。
   * @param sessionId 会话 id。
   * @param observer 观测回调。
   * @returns 幂等反注册函数（只在自己仍是当前观察者时生效）。
   */
  public setApprovalObserver(
    sessionId: string,
    observer: (event: ToolApprovalEvent) => void,
  ): () => void {
    this.approvalObservers.set(sessionId, observer);
    return (): void => {
      if (this.approvalObservers.get(sessionId) === observer) {
        this.approvalObservers.delete(sessionId);
      }
    };
  }

  /**
   * 投递审批观测事件（只给该会话的观察者；无观察者时静默）。
   * @param event 审批观测事件。
   * @returns 无返回值。
   */
  private notifyApproval(event: ToolApprovalEvent): void {
    this.approvalObservers.get(event.sessionId)?.(event);
  }

  /**
   * 咨询审批端口，带等待上限：端口不返回即按处置策略处理（fail-closed）。
   *
   * 处置二选一（`ToolGateOptions.onApprovalTimeout`）：缺省 `'deny'`（超时拒绝，
   * 迟到裁决经 discard 防写回缓存）；`'suspend'` 时抛 {@link ApprovalSuspendedError}
   * 让回合挂起（R1），宿主经 resume 注入结论——挂起是显式 opt-in，缺省行为逐位不变。
   * @param request 审批请求。
   * @returns 审批裁决（超时为 deny，挂起模式下不返回）。
   * @throws ApprovalSuspendedError 挂起模式且等待超时。
   */
  private async decideApproval(request: ApprovalRequest, signal?: AbortSignal, intent?: ToolIntent): Promise<ApprovalDecision> {
    if (AgentResumeGate.takeApproval(request.sessionId, request.callId ?? '')) return 'allow';
    const pending = ApprovalTimeout.decision(this.approvals.decide(request), { ms: this.approvalTimeoutMs, onTimeout: () => {
      this.approvals.discard?.(request);
      return this.timeoutDecision(request, 'approval', intent);
    } }, 'deny' as const);
    try {
      // 会话取消（Stop / 关闭）必须能打断审批等待：`approvalTimeoutMs<=0`（只等人）
      // 时旧实现会一直等到宿主人工作答，取消令牌置位后回合仍无法收尾。
      return await StepCancellation.wait(pending, signal);
    } catch (error) {
      // 放弃等待后撤销挂起裁决，迟到裁决不得写回缓存（ApprovalPort.discard 契约）。
      if (signal?.aborted === true) this.approvals.discard?.(request);
      throw error;
    }
  }

  /** 所有外部裁决共用安全超时与挂起构造。 */
  private timeoutDecision(request: ApprovalRequest, kind: 'approval' | 'escalation', intent?: ToolIntent): 'deny' {
    this.diagnostics.warn('approval.timeout', { sessionId: request.sessionId, tool: request.toolName, timeoutMs: this.approvalTimeoutMs });
    if (this.onApprovalTimeout === 'suspend') {
      // SA-02：挂起项携带统一审批摘要与恢复有效期——宿主只读展示摘要；
      // 逾期恢复在入口拒绝（授权语境过期，须重新审批）。
      throw new ApprovalSuspendedError(PendingRequestFactory.approval({
        requestId: request.callId ?? `${request.sessionId}:${request.toolName}:${Date.now()}`,
        toolName: request.toolName, target: request.target, args: request.args, kind,
        ...(intent === undefined ? {} : { intent }),
        ...(this.approvalResumeTtlMs > 0 ? { expiresAtMs: Date.now() + this.approvalResumeTtlMs } : {}),
      }));
    }
    return 'deny';
  }

  /**
   * 门禁检查：通过返回 undefined，否则返回带具体原因的拒绝结果（可观测性 #OBS-1：plan/审批/沙箱各自的真实拒绝原因透传，便于 UI/日志归因）。
   * @param call 待裁决的工具调用（名称 + 入参）。
   * @param sessionId 发起调用的会话 ID（审批/升级审批需要）。
   * @returns 拒绝时为带原因的失败 ToolResult；放行时为 undefined。
   */
  public async gate(call: ToolCall, sessionId: string, signal?: AbortSignal): Promise<ToolResult | undefined> {
    // 监督内核：确定性否决，优先级高于审批/沙箱/计划门禁（ML 层置于确定性否决之下）。
    if (this.supervisor !== undefined) {
      const verdict = this.supervisor.intercept(call.name);
      if (verdict !== undefined) {
        return { callId: call.id, ok: false, error: verdict };
      }
    }
    const authZenDenial = await this.authZenDenialReason(call, sessionId);
    if (authZenDenial !== undefined) {
      return { callId: call.id, ok: false, error: authZenDenial };
    }
    // 每动作意图授权（正交于审批/沙箱/RBAC）：默认 shadow 只记高风险；enforce 才拒绝。
    const intent = this.intentPolicy.evaluate(call);
    if (!intent.allow) {
      // enforce 模式的拒绝路径恒带 reason（`ToolIntentPolicy.evaluate` 唯一 allow:false 分支）。
      return { callId: call.id, ok: false, error: intent.reason! };
    }
    const denialReason = await this.denialReason(call, sessionId, signal, intent.intent);
    if (denialReason !== undefined) {
      return { callId: call.id, ok: false, error: denialReason };
    }
    this.assertCurrent();
    return undefined;
  }

  public assertCurrent(): void {
    this.authZenPolicy?.assertCurrent?.();
  }

  /** AuthZEN 策略门（可选）：只允许外部策略收紧；permit 不跳过后续内置门禁。 */
  private async authZenDenialReason(call: ToolCall, sessionId: string): Promise<string | undefined> {
    if (this.authZenPolicy === undefined) return undefined;
    try {
      const verdict = await this.authZenPolicy.decide(AuthZenToolRequestBuilder.build(call, sessionId));
      if (verdict.divergence) {
        this.diagnostics.warn('tool.authzen.divergence', {
          tool: call.name,
          callId: call.id,
          mode: verdict.mode,
          external: verdict.externalWouldBe,
        });
      }
      if (verdict.effective === 'permit') return undefined;
      const source = verdict.external ?? verdict.floor;
      const action = verdict.effective === 'ask' ? '要求人工审批' : '拒绝';
      if (this.authZenPolicy.organization) return `AuthZEN 组织策略${action}（${String(call.name)}）`;
      return `AuthZEN 策略${action}（${String(call.name)}）：${source.reasons.join('；') || '无理由'}；` +
        `policy=${source.policyVersion}#${source.policyHash.slice(0, 12)}`;
    } catch (error) {
      this.diagnostics.warn('tool.authzen.error', {
        tool: call.name,
        callId: call.id,
        error: error instanceof Error ? error.message : String(error),
      });
      return `AuthZEN 策略评估异常，已 fail-closed 拒绝（${String(call.name)}）`;
    }
  }

  /**
   * 角色门禁（F3）：角色不允许即拒，**且不咨询审批/沙箱**。
   *
   * 为什么放在审批之前：角色决定的是**能力边界**（这个角色根本有没有这项能力），
   * 而审批决定的是"这一次要不要人点确认"。先问审批会让"越权调用"走到弹框那一步——
   * 既不安全（审批可能被自动规则放行）也浪费一次交互。判据断言审批端口**零调用**。
   * @param call 待裁决的工具调用
   * @returns 拒绝原因；角色放行（或未配置角色策略）时为 undefined
   */
  private roleDenialReason(call: ToolCall): string | undefined {
    if (this.rolePolicy === undefined || this.role === undefined) return undefined;
    const verdict = this.rolePolicy.decide(this.role, call);
    return verdict.allow ? undefined : verdict.reason;
  }

  /**
   * 取具体拒绝原因；未拒绝返回 undefined。区分 plan / 审批 / 沙箱三类，便于 UI 归因（G3 可观测性）。
   * @param call 待裁决的工具调用。
   * @param sessionId 发起调用的会话 ID。
   * @returns 拒绝原因文本（含门禁类别）；三道门禁全部放行时为 undefined。
   */
  private async denialReason(call: ToolCall, sessionId: string, signal?: AbortSignal, intent?: ToolIntent): Promise<string | undefined> {
    // 角色门禁（F3 RBAC-lite）：**最先判**——角色不允许的工具，连审批都不咨询（判据断言审批零调用）。
    const roleDenial = this.roleDenialReason(call);
    if (roleDenial !== undefined) return roleDenial;
    // 计划门禁（未批准前禁止任何写类工具，哪怕审批/沙箱放行）。
    // fail-closed（2026-10-03 修）：`planMode=true` 而 `plan` 缺省时，写类工具**一律拒绝**——
    // 旧条件 `this.plan !== undefined` 让「声明了计划模式却没接计划端口」的手动/测试构造
    // 形态静默退化为无计划门禁（正是本文件 `FAIL_CLOSED_ELEVATED_SANDBOX` 要防的同型漏洞）。
    if (this.planMode && MUTATING_TOOLS.has(call.name)) {
      if (this.plan === undefined) {
        return (
          `plan mode 已开启但计划端口未注入：写类工具（${String(call.name)}）fail-closed 拒绝` +
          `（修复计划端口接线，或关闭 plan mode）`
        );
      }
      const state = this.plan.get(sessionId);
      if (state === null) {
        return `plan mode 未提交计划：写类工具（${String(call.name)}）需先 plan_write 提交计划并 plan_present 经用户批准后才能执行`;
      }
      if (state.status !== 'approved') {
        return `plan mode 未批准：当前计划状态=${String(state.status)}，写类工具（${String(call.name)}）需经用户批准后才能执行`;
      }
    }
    const target = this.targetsOf(call).join(', ');
    // R7 技能预授权（SEP-2640 `allowed-tools`）：受信技能声明的工具**免人工审批**。
    // 位置在角色/计划门禁之后、审批之前——角色与计划态是能力边界（不受技能影响），
    // 沙箱裁决在审批之后照常执行（预授权不放宽 OS 层隔离）。
    // 入参是**完整调用**（而非仅工具名）：参数级条目（`tool:glob`）要看到本次的目标文本；
    // 归因带命中的条目原文，审计才能回答「凭哪一条放行的」。
    const preapproval = this.skillPreapproval?.attributionOf(sessionId, call);
    if (preapproval !== undefined) {
      this.notifyApproval({
        phase: 'answer',
        sessionId,
        callId: call.id,
        toolName: call.name,
        target,
        approved: true,
        reason: `preapproved-by-skill:${preapproval.skillName}:${preapproval.entry}`,
      });
      return this.sandboxDenialReason(call, sessionId, signal, intent);
    }
    this.notifyApproval({
      phase: 'request',
      sessionId,
      callId: call.id,
      toolName: call.name,
      target,
    });
    const approval = await this.decideApproval({
      ...(this.authZenPolicy?.organization && { organization: this.authZenPolicy.organization }),
      sessionId,
      callId: call.id,
      toolName: call.name,
      // 多文件补丁必须把**全部**目标展示给审批；只显示首个会让用户以为只改一个文件。
      target,
      // 工具入参随审批上行（2026-11-01）：让审批弹窗能看到「到底要执行什么」，
      // 此前只有 toolName + target，用户在盲审（前端 ApprovalModal 的 args 渲染分支一直是死的）。
      // 载荷由桥截断。
      args: call.arguments,
    }, signal, intent);
    this.notifyApproval({
      phase: 'answer',
      sessionId,
      callId: call.id,
      toolName: call.name,
      target,
      approved: approval === 'allow',
      ...(approval === 'deny' ? { reason: 'approval-denied' } : {}),
    });
    if (approval !== 'allow') {
      // 审批策略拒绝：不升级（升级会绕过既定策略，违反最小权限）。
      const policyName = this.approvals.name;
      return `${String(policyName)} 策略拒绝（${String(call.name)}）：当前审批模式不允许该工具（plan mode 仅放行只读白名单；rules 模式按规则裁决；如需放行请切换 approval=auto 或加 --auto-approve）`;
    }
    return this.sandboxDenialReason(call, sessionId, signal);
  }

  /**
   * 沙箱裁决（审批之后那一道，多目标逐个检查）。
   *
   * 抽出为独立方法：技能预授权（R7）会跳过人工审批但**必须**继续走沙箱，
   * 复制这段循环就会让两条路径的隔离语义漂移（第二份手写即收敛信号）。
   *
   * @param call 工具调用。
   * @param sessionId 会话 id（升级审批需要）。
   * @returns 拒绝原因；全部目标放行时为 undefined。
   */
  private async sandboxDenialReason(call: ToolCall, sessionId: string, signal?: AbortSignal, intent?: ToolIntent): Promise<string | undefined> {
    // 多文件补丁：每个目标都过沙箱，任何一个拒绝即整条补丁拒绝（不能只检查首个）。
    for (const action of this.sandboxActionsOf(call)) {
      const decision = await this.sandbox.check(action);
      if (decision.allowed) {
        continue;
      }
      // G3/G4 核心：沙箱拒绝 → 咨询升级审批，escalate 且 elevatedSandbox 放行则放行。
      if (await this.tryEscalate(call, sessionId, decision, action, signal, intent)) {
        continue;
      }
      // `SandboxDecision` 的拒绝分支保证 reason/category 同时存在（判别联合）。
      const cat = `[${decision.category}] `;
      const reason = decision.reason;
      return `sandbox 拒绝（${String(call.name)}：${String(action.target)}）${String(cat)}${String(reason)}${String(ToolGate.repairHint(reason))}`;
    }
    return undefined;
  }

  /**
   * 沙箱拒绝后的升级尝试：escalate 且提权沙箱放行则返回 true（放行），否则保持拒绝。
   * @param call 被基础沙箱拒绝的工具调用。
   * @param sessionId 发起调用的会话 ID。
   * @param decision 基础沙箱的拒绝决定（原因透传给升级审批）。
   * @returns 升级获批且提权沙箱放行时为 true；否则 false（维持拒绝）。
   */
  private async tryEscalate(
    call: ToolCall,
    sessionId: string,
    decision: Extract<SandboxDecision, { readonly allowed: false }>,
    action: SandboxAction = this.sandboxActionOf(call),
    signal?: AbortSignal,
    intent?: ToolIntent,
  ): Promise<boolean> {
    if (this.escalation === undefined) {
      return false;
    }
    const escalation = this.escalation;
    const pending = () => ApprovalTimeout.decision(
      escalation.decide({
        sessionId,
        toolName: call.name,
        target: this.targetsOf(call).join(', '),
        reason: decision.reason,
        deniedBy: 'sandbox',
      }),
      { ms: this.approvalTimeoutMs, onTimeout: () => this.timeoutDecision({ sessionId, callId: call.id, toolName: call.name, target: action.target, args: call.arguments }, 'escalation', intent) }, 'deny' as const,
    );
    // 与主审批同一口径：取消必须能打断升级询问（超时=0 时尤其重要）。
    const verdict = AgentResumeGate.takeApproval(sessionId, call.id, 'escalation')
      ? 'escalate'
      : await StepCancellation.wait(pending(), signal);
    if (verdict !== 'escalate') {
      return false;
    }
    const elevated = await this.elevatedSandbox.check(action);
    if (!elevated.allowed) {
      // 提权被 fail-closed 复核拒绝：留痕，避免最终错误只报基础沙箱原因、看不出「曾尝试升级」。
      this.diagnostics.warn('toolGate.escalation_rejected', {
        tool: call.name,
        reason: elevated.reason,
      });
    }
    return elevated.allowed;
  }

  /**
   * 按工具类型映射沙箱动作（命令/读/写）。
   * @param call 工具调用（按名称归类到 file_read/file_write/command）。
   * @returns 对应的沙箱检查动作（含动作目标）。
   */
  private sandboxActionOf(call: ToolCall): SandboxAction {
    if (
      call.name === TOOL_NAMES.readFile ||
      call.name === TOOL_NAMES.listDir ||
      call.name === TOOL_NAMES.grep ||
      call.name === TOOL_NAMES.glob ||
      call.name === TOOL_NAMES.viewImage ||
      call.name === TOOL_NAMES.viewMedia ||
      // 读图（P2-⑬）与抓网页（P2-⑬）都不写本地文件，按「读」归类。
      // 抽帧读媒体（动画 GIF / 视频）：只读该媒体文件、不落盘（帧走内存附件），故同属「读」。
      // 漏登记的实际后果：会掉进末尾的 `command` 分支，在限制命令执行的沙箱下被误拒，
      // 且审批/沙箱展示的目标文案会退化成「当命令看」（与 plan 只读白名单同源的漏登记形态）。
      call.name === TOOL_NAMES.webFetch
    ) {
      return { kind: 'file_read', target: this.targetOf(call) };
    }
    if (
      call.name === TOOL_NAMES.writeFile ||
      call.name === TOOL_NAMES.edit ||
      call.name === TOOL_NAMES.applyPatch ||
      call.name === TOOL_NAMES.workflowMemory
    ) {
      return { kind: 'file_write', target: this.targetOf(call) };
    }
    if (call.name === TOOL_NAMES.browserScreenshot) {
      // 落盘 PNG，与 write_file 同属写类；plan 模式应被拦（不进只读白名单）。
      return { kind: 'file_write', target: this.targetOf(call) };
    }
    const executesCommand = call.name === TOOL_NAMES.shell || call.name === TOOL_NAMES.shellJob
      || call.name === TOOL_NAMES.shellInteractive || call.name === TOOL_NAMES.runCode;
    return executesCommand ? { kind: 'command', target: this.targetOf(call) }
      : { kind: 'command', target: this.targetOf(call), toolInvocation: true };
  }

  /**
   * 提取动作目标（用于审批/沙箱展示与路径裁决）。
   *
   * `apply_patch` 的 `path` 官方描述即「可省略，缺省取 `+++` 头」；原实现因此在省略 `path` 时
   * 把工具名当成路径交给审批/沙箱 ⇒ **基于路径的策略拿不到真实目标**（与自验证旁路同源）。
   * 这里从补丁头就地取首个目标（纯字符串处理，不引入 adapters 依赖，守住 `core` 零适配器红线）。
   *
   * @param call 工具调用。
   * @returns command / path / url 参数值，或补丁头目标；均缺失时退化为工具名。
   */
  private targetOf(call: ToolCall): string {
    // `ToolTargets.of` 契约：至少一个目标（无线索时回退工具名）。
    return this.targetsOf(call)[0]!;
  }

  /**
   * 提取**全部**动作目标（多文件补丁的每一段都要过审批展示与沙箱）。
   *
   * M99 review-r14 P1-1：目标提取收敛到共享 `ToolTargets`（单一真源）——CapFlow 确认门
   * 与门禁审批用同一口径，RuleApproval 命令条件规则在两处语义一致。
   * @param call 工具调用
   * @returns 目标清单（至少一个；无任何线索时为工具名）
   */
  private targetsOf(call: ToolCall): string[] {
    return ToolTargets.of(call);
  }

  /**
   * 按工具类型映射**全部**沙箱动作：多文件补丁每个目标一条，其余工具一条。
   * @param call 工具调用
   * @returns 沙箱动作清单
   */
  private sandboxActionsOf(call: ToolCall): SandboxAction[] {
    if (call.name !== TOOL_NAMES.applyPatch && call.name !== TOOL_NAMES.patchCandidates) {
      return [this.sandboxActionOf(call)];
    }
    return this.targetsOf(call).map((target) => ({ kind: 'file_write', target }));
  }

  /**
   * 给「内联解释器」类拒绝补一句**可执行的替代动作**。
   *
   * 为什么只对这类规则加提示：`node -e` / `python -c` / `pwsh -c` 被危险命令黑名单拦下时，
   * 模型看到的只有「命中危险命令规则」，于是它只会换一种引号/编码**再试一次**——2026-10-19
   * 鹈鹕会话实测连试 5 次（300→424 秒，纯浪费）。这类拒绝的补救动作是确定的：要落文件就用
   * 文件工具，要跑脚本就先写成文件再按文件名执行。其余拒绝（路径越界、递归删除）不猜意图。
   *
   * @param reason 沙箱给出的拒绝原因（`命中危险命令规则: <pattern>`）。
   * @returns 追加的提示文本（不适用时为空串）。
   */
  public static repairHint(reason: string): string {
    const inline =
      /node -e|node -eval|python3? -c|perl -e|ruby -e|php -r|powershell -c|powershell -command|pwsh -c|pwsh -command|invoke-expression/u;
    if (!inline.test(reason)) return '';
    return (
      `。补救：① 要**写/改文件**请直接用 \`write_file\` / \`edit\` / \`apply_patch\`（不要用解释器内联代码落盘）；` +
      `② 确实要跑脚本，先把脚本写成工作区内的 \`.js\` / \`.py\` 文件，再用 \`node 文件名\` / \`python 文件名\` 执行。`
    );
  }
}

export type { ToolGatePort } from '../../contracts/ports/runtime/toolGatePort.ts';
