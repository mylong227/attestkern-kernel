import type { ApprovalDecision } from '../../../../contracts/ports/runtime/approval/approvalDecision.ts';
import type { ApprovalPort } from '../../../../contracts/ports/runtime/approval/approvalPort.ts';
import type { ApprovalRequest } from '../../../../contracts/ports/runtime/approval/approvalRequest.ts';
import type { CalibrationFeed } from "../../../../contracts/ports/security/calibrationFeed.ts";
import type { ConformalDecisionEvidence } from '../../../../contracts/ports/security/conformalEvidence/conformalDecisionEvidence.ts';
import type { ConformalEvidenceSource } from '../../../../contracts/ports/security/conformalEvidence/conformalEvidenceSource.ts';
import type { ToolCall } from '../../../../contracts/ports/tool/tool/toolCall.ts';
import { AutonomyCalibrator, type CalibrationEffectClass } from "../../../security/autonomyCalibrator.ts";
import { ContextTaint } from '../../../security/contextTaint/contextTaint.ts';
import { ToolRiskScorer } from "../../../security/toolRiskScorer.ts";
import { log } from "../../../util/logger.ts";
import type { CalibratedApprovalOptions } from "../stepCalibratedApproval/calibratedApprovalOptions.ts";
import { MAX_PENDING_PER_SESSION } from "./stepCalibratedApprovalValues.ts";

export class CalibratedApprovalPort implements ApprovalPort, CalibrationFeed, ConformalEvidenceSource {
  /** 端口名（门禁日志归因用：内层名 + 校准放行标记）。 */
  public readonly name: string;
  /** 校准运行时。 */
  private readonly calibrator: AutonomyCalibrator;
  /** 放行证据回调。 */
  private readonly onRelax: ((evidence: ConformalDecisionEvidence) => void) | undefined;
  /** 待执行器取走的放行证据（会话 → callId；取走即删；按会话隔离上限）。 */
  private readonly pending = new Map<string, Map<string, ConformalDecisionEvidence>>();

  /**
   * @param inner 被装饰的审批端口。
   * @param options 校准放行装配项。
   */
  public constructor(
    private readonly inner: ApprovalPort,
    options: CalibratedApprovalOptions,
  ) {
    this.name = `${inner.name}+conformal`;
    this.calibrator = options.calibrator;
    this.onRelax = options.onRelax;
  }

  /** 内层审批端口（供组合裁决穿透装饰链）。 */
  public get delegate(): ApprovalPort {
    return this.inner;
  }

  /** {@inheritdoc ApprovalPort.decide} */
  public async decide(request: ApprovalRequest): Promise<ApprovalDecision> {
    const riskScore = ToolRiskScorer.score(request);
    const effectClass = ContextTaint.effectClassOf({
      id: 'calibrated-approval',
      name: request.toolName,
      arguments: request.args ?? {},
    });
    const calibrated = this.calibrator.thresholdFor(effectClass);
    if (calibrated.calibrated && riskScore < calibrated.threshold) {
      const unitsByClass = this.calibrator.unitsSnapshot();
      const evidence: ConformalDecisionEvidence = {
        sessionId: request.sessionId,
        toolCallId: request.callId ?? '',
        toolName: request.toolName,
        effectClass,
        riskScore,
        threshold: calibrated.threshold,
        alpha: this.calibrator.alphaOf(effectClass),
        calibrationDigest: this.calibrator.snapshot().digest,
        classDigest: this.calibrator.classDigestOf(effectClass),
        unitCount: unitsByClass[effectClass].length,
        minCalibration: this.calibrator.minCalibrationOf(),
        unitsByClass,
        riskFeatures: ToolRiskScorer.featuresOf(request),
        riskModelDigest: ToolRiskScorer.modelDigest(),
      };
      const remembered = this.remember(evidence);
      if (remembered === 'overflow') {
        // 无法暂存证据就不放行：宁可退回审批，也不产生「没有证据的统计放行」。
        log.warn('approval.conformal.evidence_overflow', {
          sessionId: evidence.sessionId,
          callId: evidence.toolCallId,
        });
        return this.inner.decide(request);
      }
      if (remembered === 'unavailable') {
        // 旧调用方未提供 callId：M45 行为保持不变（仍放行），但 AAT 无法归因。
        log.warn('approval.conformal.evidence_unavailable', {
          sessionId: evidence.sessionId,
          tool: evidence.toolName,
        });
      }
      log.info('approval.conformal.relaxed', {
        sessionId: evidence.sessionId,
        tool: evidence.toolName,
        callId: evidence.toolCallId,
        class: evidence.effectClass,
        riskScore: evidence.riskScore,
        threshold: evidence.threshold,
        alpha: evidence.alpha,
        unitCount: evidence.unitCount,
        calibrationDigest: evidence.calibrationDigest,
      });
      this.onRelax?.(evidence);
      return 'allow';
    }
    return this.inner.decide(request);
  }

  /** 撤销原审批等待与该调用的临时校准证据。 */
  public discard(request: ApprovalRequest): void {
    this.inner.discard?.(request);
    this.takeEvidence(request.sessionId, request.callId ?? '');
  }

  /** 恢复裁决逐层转发，不参与校准放行。 */
  public async complete(request: ApprovalRequest, decision: ApprovalDecision, resumeToken: string): Promise<void> {
    this.discard(request);
    await this.inner.complete?.(request, decision, resumeToken);
  }

  /** {@inheritdoc ConformalEvidenceSource.takeEvidence} */
  public takeEvidence(sessionId: string, toolCallId: string): ConformalDecisionEvidence | undefined {
    const bucket = this.pending.get(sessionId);
    if (bucket === undefined) return undefined;
    const evidence = bucket.get(toolCallId);
    if (evidence === undefined) return undefined;
    bucket.delete(toolCallId);
    if (bucket.size === 0) this.pending.delete(sessionId);
    return evidence;
  }

  /** {@inheritdoc ConformalEvidenceSource.discardSession} */
  public discardSession(sessionId: string): void {
    this.pending.delete(sessionId);
  }

  /**
   * 暂存证据（按会话有界）。
   * @param evidence 一次放行的完整证据。
   * @returns `stored` 已暂存；`unavailable` 缺 callId（旧调用方）；`overflow` 会话桶满。
   */
  private remember(
    evidence: ConformalDecisionEvidence,
  ): 'stored' | 'unavailable' | 'overflow' {
    if (evidence.toolCallId === '') return 'unavailable';
    const bucket = this.pending.get(evidence.sessionId) ?? new Map<string, ConformalDecisionEvidence>();
    // 同键已有在途证据：不覆盖（覆盖会把 A 的放行错配给 B），本次退回审批。
    if (bucket.has(evidence.toolCallId)) return 'overflow';
    if (bucket.size >= MAX_PENDING_PER_SESSION) return 'overflow';
    bucket.set(evidence.toolCallId, evidence);
    this.pending.set(evidence.sessionId, bucket);
    return 'stored';
  }

  /**
   * 吸收一个校准单元（放行装饰器本身不产生结果语义——单元来自执行结果与审批结论）。
   * @param effectClass 效果类。
   * @param score 风险分。
   * @param adverse 二元结果。
   * @returns 无返回值。
   */
  public observe(effectClass: CalibrationEffectClass, score: number, adverse: 0 | 1): void {
    this.calibrator.observe(effectClass, score, adverse);
  }

  /** {@inheritdoc CalibrationFeed.observeCall}——分数与效果类按调用特征在此统一计算（口径单一）。 */
  public observeCall(call: ToolCall, adverse: 0 | 1): void {
    const effectClass = ContextTaint.effectClassOf(call);
    const score = ToolRiskScorer.score({
      sessionId: '',
      toolName: call.name,
      target: '',
      args: call.arguments,
    });
    this.calibrator.observe(effectClass, score, adverse);
  }
}
