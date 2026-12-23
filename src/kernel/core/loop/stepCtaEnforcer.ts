import { createHash } from 'node:crypto';
import { AttestError, ErrorCode } from '../../../contracts/errors/attestError.ts';
import type { AuditRecorderPort } from '../../../contracts/ports/receipts/auditRecorderPort.ts';
import type { AgentIdentityPort } from '../../../contracts/ports/runtime/agentIdentity/agentIdentityPort.ts';
import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import type { CtaMode } from '../../../contracts/ports/security/contextTaint/ctaMode.ts';
import type { StepUpPort } from '../../../contracts/ports/security/contextTaint/stepUpPort.ts';
import type { StepUpReceipt } from '../../../contracts/ports/security/contextTaint/stepUpReceipt.ts';
import type { TaintAttestation } from '../../../contracts/ports/security/contextTaint/taintAttestation.ts';
import type { ToolEffectClass } from '../../../contracts/ports/security/contextTaint/toolEffectClass.ts';
import type { CtaAttestationBuilderPort } from '../../../contracts/ports/security/contextTaint/ctaAttestationBuilderPort.ts';
import type { TaintEvaluatorPort } from '../../../contracts/ports/security/contextTaint/taintEvaluatorPort.ts';
import type { TaintSnapshot } from '../../../contracts/ports/security/contextTaint/taintSnapshot.ts';
import type { ToolCall } from '../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolResult } from '../../../contracts/ports/tool/tool/toolResult.ts';
import { Jcs } from '../../../foundation/jcs.ts';
import { ErrorMessage } from '../../../foundation/errorMessage.ts';
import type { HostLogger } from '../../../contracts/ports/host/hostLogger.ts';
import type { StepCtaEnforcerOptions } from "./stepCtaEnforcer/stepCtaEnforcerOptions.ts";
export type { StepCtaEnforcerOptions } from "./stepCtaEnforcer/stepCtaEnforcerOptions.ts";

/**
 * 单步 CTA 执行器：污点派生 + 效果类判定 + step-up 校验 + `context_taint` 审计记录。
 *
 * 从 `StepToolExecutor` 抽出（2026-11-09 上帝类预算）：主执行器只保留「门禁 → CTA →
 * 资源锁 → 执行」的编排，CTA 的判定/记录细节收在本类。
 *
 * 失败关闭：`enforce` 档下缺少匹配回执、回执过期/摘要不符/scope 不覆盖，都返回拒绝结果；
 * 回执端口自身抛错等同「未批准」（不把异常当放行）。
 */
export class StepCtaEnforcer {
  private readonly mode: CtaMode;
  private readonly audit: AuditRecorderPort | undefined;
  private readonly stepUp: StepUpPort | undefined;
  private readonly signer: AgentIdentityPort | undefined;
  /** 污点评估端口（阶段4-d-6-b，ADR-007）：core 只认端口，不 import ContextTaint 实现。 */
  private readonly taintEvaluator: TaintEvaluatorPort | undefined;
  /** CTA 信封构建端口（阶段4-d-6-b，ADR-007）。 */
  private readonly attestationBuilder: CtaAttestationBuilderPort | undefined;
  private taint: TaintSnapshot | undefined;
  /**
   * 会话级增量折叠器（M120）：本类随 StepToolExecutor 每回合新建、recorder 单会话单流——
   * 每批只折新事件（此前 `ContextTaint.fromEvents(全史)` 每批重建，8k 事件实测 ≈3ms/批）。
   */
  private readonly taintAccumulator: ReturnType<TaintEvaluatorPort['accumulator']> | undefined;
  /** 本步每个调用的 CTA 信封（并发工具调用必须按 callId 隔离，不能只留最后一条）。 */
  private readonly attestations = new Map<string, TaintAttestation>();

  /**
   * @param options 模式 / 审计链 / step-up 端口 / 签名身份 / 污点评估与信封构建端口。
   */
  public constructor(options: StepCtaEnforcerOptions, private readonly diagnostics?: Pick<HostLogger, 'warn'>) {
    this.mode = options.mode;
    this.audit = options.audit;
    this.stepUp = options.stepUp;
    this.signer = options.signer;
    this.taintEvaluator = options.taintEvaluator;
    this.attestationBuilder = options.attestationBuilder;
    // fail-closed（与检索供给工厂同课）：CTA 启用而组合根缺端口装配 = 装配错误，不静默降级。
    if (this.mode !== 'off' && (this.taintEvaluator === undefined || this.attestationBuilder === undefined)) {
      throw new AttestError(
        ErrorCode.NOT_CONFIGURED,
        'CTA 已启用（mode ≠ off）但组合根未装配 taintEvaluator / ctaAttestationBuilder——core 只认端口，不现场构造污点实现',
      );
    }
    this.taintAccumulator = this.taintEvaluator?.accumulator();
  }

  /**
   * 每批工具执行前从事件流增量折叠污点（M120；`off` 档零成本，事件流收缩由累积器全量重折）。
   * @param events 会话事件（按发生序）。
   * @returns 无返回值。
   */
  public prepare(events: readonly SessionEvent[]): void {
    this.taint =
      this.mode === 'off' || this.taintAccumulator === undefined
        ? undefined
        : this.taintAccumulator.apply(events);
    this.attestations.clear();
  }

  /**
   * 取某次调用刚构建的 CTA 信封（MCP 客户端透传 `_meta.ctxIsolation`）。
   * @param callId 工具调用 id。
   * @returns 信封；`off` 或非本调用时为 undefined。
   */
  public attestationFor(callId: string): TaintAttestation | undefined {
    return this.attestations.get(callId);
  }

  /**
   * 把本调用的 CTA 信封注入工具上下文（MCP 客户端透传用）。
   * @param context 本步上下文。
   * @param callId 工具调用 id。
   * @returns 带信封的上下文；无信封时原样返回。
   */
  public withAttestation(context: ToolContext, callId: string): ToolContext {
    const attestation = this.attestationFor(callId);
    return attestation === undefined ? context : { ...context, ctxIsolation: attestation };
  }

  /**
   * 执行前 CTA 判定。
   * @param call 工具调用。
   * @param requestDigest 请求摘要（与决策记录同源）。
   * @returns 拒绝时的失败结果；放行/观测时 undefined。
   */
  public async check(call: ToolCall, requestDigest: string): Promise<ToolResult | undefined> {
    if (this.mode === 'off' || this.taint === undefined || this.taintEvaluator === undefined) return undefined;
    const effectClass = this.taintEvaluator.effectClassOf(call);
    const needsStepUp = this.taintEvaluator.needsStepUp(effectClass, this.taint.level);
    let receipt: StepUpReceipt | undefined;
    if (needsStepUp && this.mode === 'enforce' && this.stepUp !== undefined) {
      try {
        receipt = await this.stepUp.authorize({
          decisionId: `dec:${call.id}`,
          toolName: call.name,
          requestDigest,
          taintLevel: this.taint.level,
          effectClass,
        });
      } catch (error) {
        this.diagnostics?.warn('tool.cta.stepup_failed', {
          tool: call.name,
          callId: call.id,
          error: ErrorMessage.of(error),
        });
        receipt = undefined;
      }
    }
    this.recordTaint(call, effectClass, receipt);
    if (!needsStepUp) return undefined;
    if (this.mode === 'shadow') {
      this.diagnostics?.warn('tool.cta.shadow', {
        tool: call.name,
        callId: call.id,
        taint: this.taint.level,
        effect: effectClass,
      });
      return undefined;
    }
    if (this.validStepUpReceipt(receipt, requestDigest, call.name)) return undefined;
    return {
      callId: call.id,
      ok: false,
      error: `上下文污点级为 ${this.taint.level}，工具效果类为 ${effectClass}：本次调用缺少匹配的 step-up 审批回执，已拒绝（CTA enforce）。`,
      errorCode: 'policy-denial',
    };
  }

  /**
   * 写 `context_taint` 审计记录（执行前）。
   * @param call 工具调用。
   * @param effectClass 效果类。
   * @param receipt step-up 回执（可无）。
   * @returns 无返回值。
   */
  private recordTaint(
    call: ToolCall,
    effectClass: ToolEffectClass,
    receipt: StepUpReceipt | undefined,
  ): void {
    if (this.taint === undefined || this.attestationBuilder === undefined) return;
    const stepUpReceiptHash =
      receipt === undefined ? undefined : this.sha256Jcs(receipt);
    const attestation = this.attestationBuilder.build({
      taint: this.taint,
      invocationId: call.id,
      parentTraceRef: call.id,
      toolEffectClass: effectClass,
      ...(stepUpReceiptHash !== undefined ? { stepUpReceiptHash } : {}),
      ...(this.signer !== undefined ? { signer: this.signer } : {}),
    });
    this.attestations.set(call.id, attestation);
    if (this.audit === undefined) return;
    this.audit.append({
      kind: 'context_taint',
      at: new Date().toISOString(),
      invocationId: attestation.invocationId,
      toolCallId: call.id,
      toolName: call.name,
      taintLevel: attestation.taintLatticeLevel,
      effectClass: attestation.toolEffectClass,
      dataPlaneMerkleRoot: attestation.dataPlaneMerkleRoot,
      // R4/p06-5：覆盖范围随根落审计（旧记录只有根，无法判断是否截断过）。
      ...(attestation.dataPlaneChunkCount !== undefined
        ? { dataPlaneChunkCount: attestation.dataPlaneChunkCount }
        : {}),
      ...(attestation.dataPlaneTruncated !== undefined
        ? { dataPlaneTruncated: attestation.dataPlaneTruncated }
        : {}),
      systemPromptDigest: attestation.systemPromptDigest,
      ...(stepUpReceiptHash !== undefined ? { stepUpReceiptHash } : {}),
    });
  }

  /**
   * step-up 回执复核（绑定请求、未过期、scope 覆盖工具）。
   * @param receipt 回执。
   * @param requestDigest 请求摘要。
   * @param toolName 工具名。
   * @returns 有效时为 true。
   */
  private validStepUpReceipt(
    receipt: StepUpReceipt | undefined,
    requestDigest: string,
    toolName: string,
  ): boolean {
    if (receipt === undefined) return false;
    if (receipt.requestDigest !== requestDigest) return false;
    const expires = Date.parse(receipt.expiresAt);
    if (!Number.isFinite(expires) || expires <= Date.now()) return false;
    if (receipt.scope.length === 0) return true;
    return receipt.scope.some(
      (scope) =>
        scope === '*' ||
        scope === toolName ||
        (scope.endsWith('*') && toolName.startsWith(scope.slice(0, -1))),
    );
  }

  /**
   * JSON 值的 JCS SHA-256。
   * @param value JSON 值。
   * @returns 小写十六进制摘要。
   */
  private sha256Jcs(value: unknown): string {
    return createHash('sha256')
      .update(Jcs.serialize(value), 'utf8')
      .digest('hex');
  }
}
