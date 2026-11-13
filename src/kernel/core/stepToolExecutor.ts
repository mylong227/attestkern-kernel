import { ErrorMessage } from '../util/errorMessage.ts';
import { CancellationClassifier } from '../util/cancellationClassifier.ts';
import { HarnessTexts } from '../util/harnessTexts.ts';
import { KernelTexts } from '../util/kernelTexts.ts';
import { createHash } from 'node:crypto';
import { Jcs } from '../receipts/jcs.ts';
import { AuditRecorder } from '../receipts/auditRecorder.ts';
import type {
  AuditCalibrationSnapshotRecord,
  AuditDecisionResult,
} from '../../contracts/ports/receipts/auditRecord.ts';
import type { ConformalDecisionEvidence, ConformalEvidenceSource } from '../../contracts/ports/security/conformalEvidence.ts';
import type { CalibrationUnitsEvidence } from '../../contracts/ports/receipts/calibrationUnits.ts';
import { ConformalEvidenceBuilder } from '../security/conformalEvidenceBuilder.ts';
import { CalibrationUnitsJournal } from '../security/calibrationUnitsJournal.ts';
import type { ToolContext, ToolCall, ToolResult } from '../../contracts/ports/tool/tool.ts';
import { ToolGate, MUTATING_TOOLS, REPO_MAP_INVALIDATING_TOOLS } from './toolGate.ts';
import type { ToolGatePort } from '../../contracts/ports/runtime/toolGatePort.ts';
import type { ToolResourceGatePort } from '../../contracts/ports/runtime/toolResourceGatePort.ts';
import { ToolResourceGate } from './toolResourceGate.ts';
import { LockError } from '../util/concurrency/lockError.ts';
import { ToolScheduler } from './loop/toolScheduler.ts';
import { CancelledError } from './loop/cancelledError.ts';
import { ToolCallStager } from './loop/toolCallStager.ts';
import { ToolExecutionGuard } from './loop/toolExecutionGuard.ts';
import { ToolResultPipeline } from './loop/toolResultPipeline.ts';
import {
  EnforcementModeResolver,
  type EnforcementMode,
} from '../security/enforcementModeResolver.ts';
import { ProvenanceTracker } from '../security/provenanceTracker.ts';
import { StepCtaEnforcer } from './loop/stepCtaEnforcer.ts';
import { StepEffectRecorder } from './loop/stepEffectRecorder.ts';
import { PoisonToolTracker } from './loop/poisonToolTracker.ts';
import { StepAuthorizationGate } from './loop/stepAuthorizationGate.ts';
import { StepDelegationGate } from './loop/stepDelegationGate.ts';
import { StepCancellation } from './loop/stepCancellation.ts';
import { StepApprovalAuditor } from './loop/stepApprovalAuditor.ts';
import type { AuthorizationToken } from '../../contracts/ports/receipts/authorizationToken.ts';
import { SupervisorHealthSignal } from '../supervisor/supervisorHealthSignal.ts';
import { RuntimeFlags } from './runtimeFlags.ts';
import { TOOL_NAMES } from '../../contracts/ports/tool/toolNames.ts';
import { log } from '../util/logger.ts';
import type { StepRunnerDeps } from './stepTypes.ts';
import type { CapFlowPort } from '../../contracts/ports/security/capflow.ts';

/** 快照 id 去重窗口（只需覆盖「同一批无新观测的连续放行」；超限 FIFO 淘汰防内存滞留）。 */
const MAX_WRITTEN_SNAPSHOTS = 256;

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
  /** 批级事件暂存（按 callId 收集、按模型调用序 flush）；异常出口统一 clear。 */
  private readonly stager = new ToolCallStager();
  /** 工具结果横切管线（打码/外溢/注入隔离/沙箱标注/附件外置/监督上报）。 */
  private readonly resultPipeline: ToolResultPipeline;
  /** 执行前审计记录器（AAT；`auditRecords !== true` 时 undefined）。 */
  private readonly audit: AuditRecorder | undefined;
  /** 共形放行证据源（M47；未启用校准时 undefined）。 */
  private readonly conformalEvidence: ConformalEvidenceSource | undefined;
  /** 校准单元 sidecar 增量规划器（M47；可选，缺省每回合全量）。 */
  private readonly calibrationUnitsJournal: CalibrationUnitsJournal | undefined;
  /**
   * 本执行器已写过的校准快照 id（跨回合重复写同一快照是可接受的：复核器取首个；
   * 此集合只避免同批无新观测时重复落盘，FIFO 截断防止长会话滞留）。
   */
  private readonly writtenCalibrationSnapshots = new Set<string>();
  /** 上下文污点隔离执行器（CTA；`off` 档零成本）。 */
  private readonly cta: StepCtaEnforcer;
  /** 效果日志记录器（可选；有副作用工具执行前 intent / 执行后 result）。 */
  private readonly effects: StepEffectRecorder;
  /** 单次授权执行器（AAT §6.4；台账未启用时恒放行）。 */
  private readonly auth: StepAuthorizationGate;
  /** 审批观测期间的请求摘要（callId → digest；供 approval 审计记录）。 */
  private readonly approvalDigests = new Map<string, string>();
  /** approval 审计记录生产者。 */
  private readonly approvalAuditor: StepApprovalAuditor;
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
    });
    /** 能力数据流防火墙（M59，可选）：undefined = off（零行为变更）。 */
    this.capflow = deps.capflow;
    this.audit =
      deps.auditRecords === true ? AuditRecorder.fromSink(deps.recorder) : undefined;
    this.conformalEvidence = deps.conformalEvidence;
    this.calibrationUnitsJournal = deps.calibrationUnitsJournal;
    this.cta = new StepCtaEnforcer({
      mode: deps.ctaMode ?? 'off',
      ...(this.audit !== undefined ? { audit: this.audit } : {}),
      ...(deps.ctaStepUp !== undefined ? { stepUp: deps.ctaStepUp } : {}),
      ...(deps.ctaSigner !== undefined ? { signer: deps.ctaSigner } : {}),
    });
    this.effects = new StepEffectRecorder(deps.effectJournal);
    this.auth = new StepAuthorizationGate(deps.authorizationLedger);
    this.approvalAuditor = new StepApprovalAuditor(this.audit);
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
    const toolContext = StepCancellation.withSignal(context, this.deps.signal);
    // M47：批次边界清掉上一批未消费的共形证据，防止跨回合同 callId 错配。
    this.conformalEvidence?.discardSession?.(context.sessionId);
    this.provenance = EnforcementModeResolver.observes(this.provenanceMode)
      ? ProvenanceTracker.fromEvents(this.deps.recorder.allEvents())
      : undefined;
    this.cta.prepare(this.deps.recorder.allEvents());
    if (this.audit !== undefined) {
      this.audit.append({ kind: 'heartbeat', at: new Date().toISOString() });
    }
    // 审批观测器**按会话**注册、只在本批存续（2026-11-11 审计 P1）：共享门禁上挂一个
    // 全局槽位会让并发会话的审批事件写进彼此审计链；注册移到这里还保证回合结束后
    // 不再钉住本回合的记录器闭包（finally 反注册）。
    const unbindApprovalObserver = this.gate.setApprovalObserver?.(
      context.sessionId,
      (event) =>
        this.approvalAuditor.note(event, this.approvalDigests.get(event.callId) ?? ''),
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
        if (!scheduled.result.ok && !this.stager.hasToolCall(scheduled.call.id)) {
          log.warn('tool.pairing.sweep', { tool: scheduled.call.name, callId: scheduled.call.id });
          this.stager.stage(scheduled.call.id, {
            kind: 'toolCall',
            run: () =>
              this.deps.recorder.toolCall(
                scheduled.call.id,
                scheduled.call.name,
                scheduled.call.arguments,
                scheduled.call.thoughtSignature,
              ),
          });
          this.stager.stage(scheduled.call.id, {
            kind: 'toolResult',
            run: () =>
              this.deps.recorder.toolResult(
                scheduled.call.id,
                false,
                undefined,
                HarnessTexts.runtime('toolExecutionError', { message: scheduled.result.error ?? '' }),
              ),
          });
        }
        this.stager.flush(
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
        this.flushCompleted(calls, completed);
      }
      throw error;
    } finally {
      // 异常安全：任何出口都不得把暂存动作泄漏到下一批（泄漏=事件重复落盘）。
      this.stager.clear();
      unbindApprovalObserver?.();
    }
  }

  /**
   * 取消出口：按模型调用序落盘**已完成**调用的暂存事件（2026-11-08 审计 P1）。
   *
   * 「已完成」的判据是双重的：
   *  1. 在 `completed` 里（`runToolCall` 正常返回，副作用与结果都已落地）；
   *  2. 或虽未返回但已暂存 tool_result（结果管线中途被取消）——只写 tool_call 会留下
   *     未被 `tool` 消息响应的孤儿调用，故这种情况也按已完成处理。
   * 其余调用（取消时只暂存了 tool_call）不写，交给调用方的 `clear()` 丢弃。
   * @param calls 本步模型调用序列（model-order）。
   * @param completed 已完成调用 → 是否成功。
   * @returns 无返回值。
   */
  private flushCompleted(
    calls: readonly ToolCall[],
    completed: ReadonlyMap<string, boolean>,
  ): void {
    for (const call of calls) {
      const ok = completed.get(call.id);
      if (ok === undefined) {
        if (!this.stager.hasToolResult(call.id)) {
          continue;
        }
        this.stager.flush(call, 'failure');
        continue;
      }
      this.stager.flush(call, ok ? 'success' : 'failure');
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
    this.stager.stage(call.id, {
      kind: 'toolCall',
      run: () =>
        this.deps.recorder.toolCall(call.id, call.name, call.arguments, call.thoughtSignature),
    });
    this.stager.stage(call.id, {
      kind: 'toolResult',
      run: () => this.deps.recorder.toolResult(call.id, false, undefined, reason),
    });
    return true;
  }

  /**
   * 能力数据流评估（M59）：enforce 命中 ⇒ staged 配对拒绝（CAPFLOW_DENIED）并返回 true；
   * shadow 命中 ⇒ log 留证并放行；未命中/异常 ⇒ 放行。
   * @param call 待执行调用。
   * @returns 已拒绝为 true（调用方直接返回 false，不再走后续门禁）。
   */
  private assessCapflow(call: ToolCall): boolean {
    let decision;
    try {
      decision = this.capflow?.assess({ name: call.name });
    } catch (error) {
      log.warn('tool.capflow.assess_failed', { tool: call.name, error: String(error) });
      return false;
    }
    if (decision === undefined || !decision.blocked) {
      if (decision?.ruleId !== undefined) {
        log.warn('tool.capflow.shadow', { tool: call.name, callId: call.id, rule: decision.ruleId });
      }
      return false;
    }
    const reason = HarnessTexts.runtime('capflowDenied', { detail: decision.detail ?? decision.ruleId ?? '' });
    log.warn('tool.capflow.blocked', { tool: call.name, callId: call.id, rule: decision.ruleId });
    this.stager.stage(call.id, {
      kind: 'toolCall',
      run: () =>
        this.deps.recorder.toolCall(call.id, call.name, call.arguments, call.thoughtSignature),
    });
    this.stager.stage(call.id, {
      kind: 'toolResult',
      run: () => this.deps.recorder.toolResult(call.id, false, undefined, reason),
    });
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
  ): Promise<{ readonly denial?: ToolResult | undefined; readonly decision: AuditDecisionResult }> {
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
   * 写执行前审计决策记录（AAT / Rule Provenance）。
   *
   * 必须在工具执行**之前**调用：记录的时序本身就是「策略在执行前生效」的证据。
   * `auditRecords !== true` 时零开销返回；记录失败（审计链坏）直接抛错，由上层按
   * 回合失败处理——审计层不静默丢证据。
   *
   * @param call 工具调用。
   * @param decision 门禁结果。
   * @param requestDigest 本次请求摘要。
   * @param sessionId 会话 id（sidecar 增量状态按会话隔离）。
   * @param authorization 单次授权令牌（allow 时签发；可无）。
   * @param conformal 共形放行证据（M47；仅统计放行的调用有）。
   * @returns 请求摘要（调用方复用）。
   */
  private recordDecision(
    call: ToolCall,
    decision: AuditDecisionResult,
    requestDigest: string,
    sessionId: string,
    authorization?: AuthorizationToken | undefined,
    conformal?: ConformalDecisionEvidence | undefined,
  ): string {
    if (this.audit === undefined) return requestDigest;
    const snapshotId =
      conformal !== undefined
        ? ConformalEvidenceBuilder.snapshotId({
            effectClass: conformal.effectClass,
            alpha: conformal.alpha,
            minCalibration: conformal.minCalibration,
            units: conformal.unitsByClass[conformal.effectClass],
            globalDigest: conformal.calibrationDigest,
          })
        : undefined;
    // 先写 units 事件，再取时间戳写快照/决策：AAT 时序必须 units ≤ snapshot ≤ decision，
    // 否则 `AatExporter.verify` 会判 TIMESTAMP_REGRESSION。
    const at =
      conformal !== undefined && snapshotId !== undefined
        ? this.recordCalibrationEvidence(sessionId, conformal, snapshotId)
        : new Date().toISOString();
    const record = {
      kind: 'decision' as const,
      at,
      decisionId: `dec:${call.id}`,
      toolCallId: call.id,
      toolName: call.name,
      requestDigest,
      policySnapshotHash: this.deps.policySnapshotHash ?? '',
      result: decision,
      defaultApplied: decision === 'allow' ? ('allow' as const) : ('deny' as const),
      failClosed: decision === 'unavailable',
      evaluatorId: conformal !== undefined ? 'tool-gate+conformal' : 'tool-gate',
      ...(this.deps.auditPrincipal !== undefined
        ? { principal: this.deps.auditPrincipal }
        : {}),
      ...(authorization !== undefined
        ? {
            authorizationId: authorization.authorizationId,
            validUntil: authorization.validUntil,
          }
        : {}),
      ...(conformal !== undefined
        ? {
            conformal: {
              alpha: conformal.alpha,
              threshold: conformal.threshold,
              riskScore: conformal.riskScore,
              effectClass: conformal.effectClass,
              calibrationDigest: conformal.calibrationDigest,
              classDigest: conformal.classDigest,
              calibrationSnapshotId: snapshotId ?? '',
              unitCount: conformal.unitCount,
              riskFeatures: conformal.riskFeatures,
              riskModelDigest: conformal.riskModelDigest,
            },
          }
        : {}),
    };
    this.audit.append(record);
    return requestDigest;
  }

  /**
   * 写校准证据（M47）：先写单元 sidecar 事件，再写**小体积**快照审计记录。
   *
   * 顺序不可换：AAT 链序是「单元事件 → 快照记录 → 决策」；离线复核器先按
   * `baseSnapshotId` 还原 `unitsByClass`，再校验快照摘要/阈值。
   *
   * 单元不进审计链：审计链每回合会被 `AuditRecorder.fromSink` 逐条重算，
   * 内联大数组会让长会话的每回合成本随「快照数 × 单元数」增长。sidecar 用
   * 首个全量 + 后续增量，总字节 O(基线 + 观测数)。
   *
   * @param sessionId 会话 id（增量状态按会话隔离）。
   * @param evidence 共形放行证据。
   * @param snapshotId 快照 id（与决策记录同一计算，避免二次哈希口径漂移）。
   * @returns 快照/决策共用的时间戳（在 units 事件之后生成，避免 AAT 时序回退）。
   */
  private recordCalibrationEvidence(
    sessionId: string,
    evidence: ConformalDecisionEvidence,
    snapshotId: string,
  ): string {
    if (this.audit === undefined) return new Date().toISOString();
    if (this.writtenCalibrationSnapshots.has(snapshotId)) return new Date().toISOString();
    const units: CalibrationUnitsEvidence =
      this.calibrationUnitsJournal !== undefined
        ? this.calibrationUnitsJournal.plan(sessionId, snapshotId, evidence.unitsByClass)
        : {
            snapshotId,
            baseSnapshotId: null,
            mode: 'full',
            unitsByClass: evidence.unitsByClass,
          };
    this.deps.recorder.calibrationUnits(units);
    this.calibrationUnitsJournal?.commit(sessionId, snapshotId, evidence.unitsByClass);
    const at = new Date().toISOString();
    const snapshot: AuditCalibrationSnapshotRecord = {
      kind: 'calibration_snapshot',
      at,
      snapshotId,
      effectClass: evidence.effectClass,
      alpha: evidence.alpha,
      minCalibration: evidence.minCalibration,
      unitCount: evidence.unitCount,
      digest: evidence.classDigest,
      globalDigest: evidence.calibrationDigest,
      threshold: evidence.threshold,
    };
    this.audit.append(snapshot);
    this.writtenCalibrationSnapshots.add(snapshotId);
    while (this.writtenCalibrationSnapshots.size > MAX_WRITTEN_SNAPSHOTS) {
      const oldest = this.writtenCalibrationSnapshots.values().next().value;
      if (oldest === undefined) break;
      this.writtenCalibrationSnapshots.delete(oldest);
    }
    return at;
  }

  /**
   * 请求摘要：`SHA-256(JCS({sessionId, tool, args}))`。
   * @param call 工具调用。
   * @param sessionId 会话 ID。
   * @returns 64 位十六进制摘要。
   */
  private requestDigestOf(call: ToolCall, sessionId: string): string {
    return createHash('sha256')
      .update(
        Jcs.serialize({
          sessionId,
          tool: call.name,
          args: call.arguments,
        }),
        'utf8',
      )
      .digest('hex');
  }

  /**
   * 执行单个工具调用（审批 → 沙箱 → pre 钩子 → 执行 → post 钩子）。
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
    // 2026-11-11 审计 P2：批次已取消就**不启动**调用（旧实现先执行后竞速，副作用照跑）。
    StepCancellation.throwIfCancelled(context.signal);
    // 2026-10-28：模型给的参数 JSON 不可修复 ⇒ **在一切门禁之前拒绝**，并补配对失败结果。
    // 空参数继续执行 `write_file`/`shell` 是比"报错"危险得多的失败方向；让模型看到具体原因，
    // 下一轮自行重发合法参数。这一步不触发审批/沙箱/资源锁，也不产生任何副作用。
    if (call.parseError !== undefined) {
      const reason = HarnessTexts.runtime('toolArgsParseFailed', { reason: call.parseError });
      log.warn('tool.parse_error', { tool: call.name, callId: call.id });
      this.stager.stage(call.id, {
        kind: 'toolCall',
        run: () =>
          this.deps.recorder.toolCall(call.id, call.name, call.arguments, call.thoughtSignature),
      });
      this.stager.stage(call.id, {
        kind: 'toolResult',
        run: () => this.deps.recorder.toolResult(call.id, false, undefined, reason),
      });
      return false;
    }
    // SEC-03：不可信来源片段进入写类工具参数 ⇒ enforce 时 fail-closed（shadow 只记录）。
    if (this.blockedByProvenance(call)) return false;
    // M59 能力数据流防火墙：结构层来源裁决先于一切门禁（enforce 拒 / shadow 留证放行）。
    // fail-soft：assess 实现异常按放行处理（告警留痕），诊断不崩执行——不可判定的闸门
    // 不能假装拦住了，花费上界由既有防线（注入护栏/片段层/审批）兜底。
    if (this.capflow !== undefined) {
      if (this.assessCapflow(call)) return false;
    }
    // 委托令牌：工具名必须在 authority.scopes 覆盖范围内（子代理/工作流再收窄一层）。
    const delegationDenial = StepDelegationGate.denialOf(context.delegation, call.name, context.delegationSigner, context.delegationUsage, context.delegationTrust, context.delegationRevocations);
    if (delegationDenial !== undefined) return this.rejectWithPairing(call, StepDelegationGate.messageOf(delegationDenial, call.name), delegationDenial);
    if (context.delegation !== undefined && this.audit !== undefined) this.audit.append(StepDelegationGate.recordOf(context.delegation, call.id));
    // 审批 + 沙箱门禁（用户配置策略层）：native 与 JS 路径共用同一道门禁，
    // 保证 --approval / --sandbox 在两种后端下行为一致（修复 #66 旁路缺陷）。
    //
    // 2026-11-07 审计 P0：门禁端口自身抛异常时，旧实现让它穿到 ToolScheduler.safeExecute，
    // 转成失败结果后被调用点丢弃——staged 为空 ⇒ 事件流**既无 tool_call 也无 tool_result**，
    // 模型看到的是自己从未调用过。此处把异常收敛为「带原因的拒绝结果」，与正常拒绝共用
    // 同一条配对补录路径，守住「每步配对」铁律。
    const requestDigest = this.requestDigestOf(call, context.sessionId);
    this.approvalDigests.set(call.id, requestDigest);
    const gated = await this.gateWithPairing(call, context.sessionId);
    this.approvalDigests.delete(call.id);
    // M47：取走共形放行证据（无论审计是否开启都取走，避免证据在端口内滞留）。
    const taken = this.conformalEvidence?.takeEvidence(context.sessionId, call.id);
    if (taken !== undefined && taken.toolName !== call.name) {
      // 同一 callId 被不同工具复用：宁可丢证据，也不把 A 的放行归因到 B。
      log.warn('approval.conformal.evidence_mismatch', {
        callId: call.id,
        expected: call.name,
        actual: taken.toolName,
      });
    }
    const conformal = taken !== undefined && taken.toolName === call.name ? taken : undefined;
    const auth = this.auth.authorize(
      call,
      requestDigest,
      gated.decision,
      this.deps.policySnapshotHash ?? '',
    );
    this.recordDecision(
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
      return this.rejectWithPairing(call, denied.error ?? '', 'tool.denied');
    }
    if (auth.denialCode !== undefined) {
      const code = auth.denialCode;
      const text = KernelTexts.get('authorization.deny.text.1', { arg0: code });
      return this.rejectWithPairing(call, text, 'tool.authorization.denied');
    }
    // P0 CTA：门禁通过后、执行前做污点检查；enforce 档无 step-up 回执即拒（配对照补）。
    const ctaDenied = await this.cta.check(call, requestDigest);
    if (ctaDenied !== undefined) {
      return this.rejectWithPairing(call, ctaDenied.error ?? '', 'tool.cta.denied');
    }
    // 门禁/审批/CTA 都是 await 点：期间按下的 Stop 必须在**落事件与执行之前**生效，
    // 否则会出现「已取消但仍产生 tool_call 事件 + 真实副作用」的错位（2026-11-11 审计 P2）。
    StepCancellation.throwIfCancelled(context.signal);
    log.info('tool.call', { tool: call.name, callId: call.id });
    this.stager.stage(call.id, {
      kind: 'toolCall',
      run: () =>
        this.deps.recorder.toolCall(call.id, call.name, call.arguments, call.thoughtSignature),
    });
    // 工具级资源域闸（2026-10-28，BLOCKERS §5）：门禁**之后**取锁（等审批绝不持锁）、
    // pre 钩子**之前**——钩子语义是"执行前拦截/审计"，应在互斥窗口内。取锁失败（会话取消）
    // 走与门禁拒绝相同的配对兜底：补 tool_result，绝不留孤儿 tool_call。
    const acquired = await this.acquireResourceDomains(call, context);
    if (typeof acquired === 'boolean') return acquired;
    const executionContext = this.cta.withAttestation(context, call.id);
    const hookContext = {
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
        this.recordRollbackTombstone(call, result, context.sessionId);
      } else {
        await this.recordToolResult(call.name, result, context.sessionId);
      }
      // M19-d：毒工具计数——只统计真实执行结果（成功清零 / 失败累加）。
      this.poison.note(call.name, result.ok, result.error);
      recorded = true;
      await this.runPostHookSafely(hookContext, call, result);
      // U4：写类工具成功执行后主动失效 repo-map 缓存（消除 30s TTL 陈旧窗口）。
      this.maybeInvalidateRepoMap(call, result);
      return result.ok;
    } catch (error) {
      // 取消不是工具失败：不得补录 failed tool_result（那会把「用户停止」伪装成「工具出错」，
      // 且回合会继续下一轮）。直接穿透给 TurnRunner/Agent 走取消收尾。
      if (ToolExecutionGuard.isCancellation(error)) throw error;
      this.effects.finish(effectId, false, ErrorMessage.of(error));
      if (!recorded) {
        // 2026-11-07 审计 P1-23：`recordToolResult` 可能**已暂存 toolResult 之后**才抛错
        // （例如附件外置/监督上报阶段）。此时再补录会落下同 callId 的第二条 tool_result。
        // 以暂存动作为准：已有 toolResult 就不再补，也不重复上报失败。
        if (!this.stager.hasToolResult(call.id)) {
          // 兜底配对：链路异常（pre 钩子抛错 / 工具端口抛错 / 外溢落盘失败等）必须让模型
          // 看到一条失败结果，绝不留孤儿 tool_call（否则下一步请求 HTTP 400）。
          const message = ErrorMessage.of(error);
          const text = HarnessTexts.runtime('toolExecutionError', { message });
          log.warn('tool.call.failed', { tool: call.name, callId: call.id, error: message });
          this.stager.stage(call.id, {
            kind: 'toolResult',
            run: () => this.deps.recorder.toolResult(call.id, false, undefined, text),
          });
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
   * 拒绝并补配对（tool_call + tool_result），保证事件流不留孤儿调用。
   * @param call 工具调用。
   * @param text 拒绝原因（模型可见）。
   * @param event 日志事件名。
   * @returns 恒 false（调用方直接 return）。
   */
  private rejectWithPairing(call: ToolCall, text: string, event: string): false {
    log.warn(event, { tool: call.name, callId: call.id, error: text });
    this.stager.stage(call.id, {
      kind: 'toolCall',
      run: () =>
        this.deps.recorder.toolCall(call.id, call.name, call.arguments, call.thoughtSignature),
    });
    this.stager.stage(call.id, {
      kind: 'toolResult',
      run: () => this.deps.recorder.toolResult(call.id, false, undefined, text),
    });
    return false;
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
      this.stager.stage(call.id, {
        kind: 'toolResult',
        run: () => this.deps.recorder.toolResult(call.id, false, undefined, reason),
      });
      return false;
    }
  }

  /**
   * 跑 post 钩子并隔离其异常（两条执行路径共用，调用方 `await` 保证时序不变）。
   *
   * post 钩子抛错时只告警、绝不改写已成功的结果：工具的副作用（文件写 / 命令执行）
   * 在此之前已经落地，把钩子异常谎报成「工具执行异常」会让模型以过时假设重试、
   * 并给监督内核一条假失败信号（2026-10-01 审计）。
   *
   * @param hookContext 钩子上下文（会话 / 工具名 / 目标 / 实参）。
   * @param call 工具调用（日志归因用）。
   * @param result 工具真实结果（原样交给钩子）。
   * @returns 无返回值（钩子异常被吞掉并留 `tool.hook.post.failed` 观测行）。
   */
  private async runPostHookSafely(
    hookContext: {
      sessionId: string;
      toolName: string;
      target: string;
      args: Record<string, unknown>;
    },
    call: ToolCall,
    result: ToolResult,
  ): Promise<void> {
    if (this.deps.hooks === undefined) {
      return;
    }
    try {
      await this.deps.hooks.post(hookContext, result);
    } catch (hookError) {
      const message = ErrorMessage.of(hookError);
      log.warn('tool.hook.post.failed', { tool: call.name, callId: call.id, error: message });
    }
  }

  /**
   * U4：**明确会写工作区文件**的工具成功后主动失效 repo-map 缓存，消除 TTL 陈旧窗口。
   * fail-closed：workspaceRoot 未注入 / 工具未成功 / 非写文件工具 / 失效抛错，均静默跳过，绝不崩主流程。
   *
   * 为什么不用 `MUTATING_TOOLS`（2026-10-25）：后者含 `shell` / `run_code` / 子代理等
   * 「可能写盘但不可预知改了哪些文件」的工具，一次成功就会触发 `contentHashes()` 的
   * **全仓重读 + SHA1**（本机 1.0–2.4 s）。`shell` 在真实回合里频率最高（构建/测试/格式化），
   * 实测 20 次可白烧 24–48 s。现在这类工具交给 `fs.watch` 的脏标记 + TTL 复核；只有
   * `REPO_MAP_INVALIDATING_TOOLS`（write_file/edit/apply_patch/patch_candidates/rollback）立即失效。
   *
   * 仍走**软失效**（`invalidate`）而非硬删：未变则复用同一语料实例，真变才重建。
   *
   * @param call 已执行的工具调用。
   * @param result 该调用的结果（只读 ok）。
   * @returns 无返回值（失败静默）。
   */
  private maybeInvalidateRepoMap(call: ToolCall, result: { ok: boolean }): void {
    if (this.deps.workspaceRoot === undefined) {
      return;
    }
    if (!result.ok) {
      return;
    }
    if (!REPO_MAP_INVALIDATING_TOOLS.has(call.name)) {
      return;
    }
    try {
      this.deps.repoMapContext.invalidate(this.deps.workspaceRoot);
    } catch {
      // 缓存失效失败不影响主流程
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
    hookContext: {
      sessionId: string;
      toolName: string;
      target: string;
      args: Record<string, unknown>;
    },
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
    await this.recordToolResult(call.name, nativeResult, context.sessionId);
    await this.runPostHookSafely(hookContext, call, nativeResult);
    this.maybeInvalidateRepoMap(call, nativeResult);
    // 2026-11-11 审计 P2：native 路径与 JS 路径同为真实执行，毒工具连败口径必须一致
    // （此前 native 失败不计数——接管路径的连败永远触发不了改道提示）。
    this.poison.note(call.name, nativeResult.ok, nativeResult.error);
    // M45 校准观测：native 执行结果同样入校准集（口径与 JS 路径一致）。
    this.deps.calibration?.observeCall(call, nativeResult.ok ? 0 : 1);
    return nativeResult.ok;
  }

  /**
   * 落回滚墓碑事件（成功回滚专用，见 runToolCall 内的调用点）。
   *
   * 监督上报照常（回滚成功不是失败信号）；外溢/注入护栏不适用——墓碑不是模型可见的
   * tool 结果，投影层把 note 翻成 user 说明。
   * @param call 发起回滚的工具调用。
   * @param result 回滚工具的成功结果（note 取其 output，含目标检查点与事件数）。
   * @param sessionId 会话 ID（保留参数与 recordToolResult 对齐，供日志与未来分流）。
   * @returns 无返回值。
   */
  private recordRollbackTombstone(call: ToolCall, result: ToolResult, sessionId: string): void {
    const note =
      result.output ?? result.error ?? HarnessTexts.runtime('rollbackNote', { callId: call.id });
    this.stager.stage(call.id, {
      kind: 'rollback',
      run: () => this.deps.recorder.rollback(call.id, result.ok, note),
    });
    log.info('tool.rollback.tombstone', { tool: call.name, callId: call.id, sessionId });
    this.deps.supervisor?.report(call.name, result.ok ? 'success' : 'failure', note);
  }

  /**
   * 记录工具结果：横切处理交给 {@link ToolResultPipeline}，本方法只负责暂存事件动作。
   *
   * @param toolName 工具名（外溢与监督上报用）。
   * @param result 原始工具结果。
   * @param sessionId 会话 id（外溢后端定位用）。
   * @returns 记录（含打码 / 外溢 / 注入隔离 / 沙箱标注 / 监督上报）完成后的 Promise。
   */
  private async recordToolResult(
    toolName: string,
    result: ToolResult,
    sessionId: string,
  ): Promise<void> {
    const prepared = await this.resultPipeline.prepare(toolName, result, sessionId);
    const annotated = prepared.result;
    this.stager.stage(annotated.callId, {
      kind: 'toolResult',
      run: () =>
        this.deps.recorder.toolResult(
          annotated.callId,
          annotated.ok,
          annotated.output,
          annotated.error,
          prepared.files,
        ),
    });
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


