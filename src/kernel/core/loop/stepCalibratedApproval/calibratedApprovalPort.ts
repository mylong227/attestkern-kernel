import type { ApprovalDecision } from '../../../../contracts/ports/runtime/approval/approvalDecision.ts';
import type { ApprovalPort } from '../../../../contracts/ports/runtime/approval/approvalPort.ts';
import { APPROVAL_SOURCE_CAPFLOW_CONFIRM } from '../../../../contracts/ports/runtime/approval/approvalRequest.ts';
import type { ApprovalRequest } from '../../../../contracts/ports/runtime/approval/approvalRequest.ts';
import type { CalibrationFeed } from "../../../../contracts/ports/security/calibrationFeed.ts";
import type { ConformalDecisionEvidence } from '../../../../contracts/ports/security/conformalEvidence/conformalDecisionEvidence.ts';
import type { ConformalEvidenceSource } from '../../../../contracts/ports/security/conformalEvidence/conformalEvidenceSource.ts';
import type { AutonomyCalibrationPort } from '../../../../contracts/ports/security/autonomyCalibrationPort.ts';
import type { RiskScoringPort } from '../../../../contracts/ports/security/riskScoringPort.ts';
import type { TaintEvaluatorPort } from '../../../../contracts/ports/security/contextTaint/taintEvaluatorPort.ts';
import type { CalibrationEffectClass } from '../../../../contracts/ports/security/calibrationSnapshot.ts';
import type { ToolCall } from '../../../../contracts/ports/tool/tool/toolCall.ts';
import type { HostLogger } from '../../../../contracts/ports/host/hostLogger.ts';
import type { CalibratedApprovalOptions } from "../stepCalibratedApproval/calibratedApprovalOptions.ts";
import { MAX_PENDING_PER_SESSION } from "./stepCalibratedApprovalValues.ts";

export class CalibratedApprovalPort implements ApprovalPort, CalibrationFeed, ConformalEvidenceSource {
  /** 端口名（门禁日志归因用：内层名 + 校准放行标记）。 */
  public readonly name: string;
  /** 校准运行时（端口注入，阶段4-d-6-b）。 */
  private readonly calibrator: AutonomyCalibrationPort;
  /** 风险评分端口（端口注入，阶段4-d-6-b）。 */
  private readonly riskScorer: RiskScoringPort;
  /** 污点评估端口（效果类判定，端口注入，阶段4-d-6-b）。 */
  private readonly taint: TaintEvaluatorPort;
  /** 放行证据回调。 */
  private readonly onRelax: ((evidence: ConformalDecisionEvidence) => void) | undefined;
  /** 待执行器取走的放行证据（会话 → callId；取走即删；按会话隔离上限）。 */
  private readonly pending = new Map<string, Map<string, ConformalDecisionEvidence>>();

  /**
   * @param inner 被装饰的审批端口。
   * @param options 校准放行装配项（三端口由组合根装配）。
   */
  public constructor(
    private readonly inner: ApprovalPort,
    options: CalibratedApprovalOptions,
    private readonly diagnostics?: Pick<HostLogger, 'info' | 'warn'>,
  ) {
    this.name = `${inner.name}+conformal`;
    this.calibrator = options.calibrator;
    this.riskScorer = options.riskScorer;
    this.taint = options.taint;
    this.onRelax = options.onRelax;
  }

  /** 内层审批端口（供组合裁决穿透装饰链）。 */
  public get delegate(): ApprovalPort {
    return this.inner;
  }

  /** {@inheritdoc ApprovalPort.decide} */
  public async decide(request: ApprovalRequest): Promise<ApprovalDecision> {
    // R4/p11-3（P2）：CapFlow 确认门**不得**被统计放行装饰绕过。
    //
    // 为什么必须在这里拦：`ToolRiskScorer` 的特征面刻意不含污点级（见该类自述），而确认门
    // 恰恰是为「用不可信数据拼出的、看起来平淡的调用」设的——它的风险分天然偏低，被共形
    // 放行命中的概率反而最高。放过去之后 AAT 里留下的是带 conformal 证据的 approved 记录，
    // 审计面看不出「本该问人却没问」。确认门的裁决只能来自真人/宿主：这里原样委托内层
    // 审批端口（不产生证据、不消耗校准单元、不改写裁决）。
    if (request.source === APPROVAL_SOURCE_CAPFLOW_CONFIRM) {
      this.diagnostics?.info('approval.conformal.skipped_capflow_confirm', {
        sessionId: request.sessionId,
        callId: request.callId ?? '',
        tool: request.toolName,
      });
      return this.inner.decide(request);
    }
    const riskScore = this.riskScorer.score(request);
    const effectClass = this.taint.effectClassOf({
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
        riskFeatures: this.riskScorer.featuresOf(request),
        riskModelDigest: this.riskScorer.modelDigest(),
      };
      const remembered = this.remember(evidence);
      if (remembered === 'overflow') {
        // 无法暂存证据就不放行：宁可退回审批，也不产生「没有证据的统计放行」。
        this.diagnostics?.warn('approval.conformal.evidence_overflow', {
          sessionId: evidence.sessionId,
          callId: evidence.toolCallId,
        });
        return this.inner.decide(request);
      }
      if (remembered === 'unavailable') {
        // 旧调用方未提供 callId：M45 行为保持不变（仍放行），但 AAT 无法归因。
        this.diagnostics?.warn('approval.conformal.evidence_unavailable', {
          sessionId: evidence.sessionId,
          tool: evidence.toolName,
        });
      }
      this.diagnostics?.info('approval.conformal.relaxed', {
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
    const effectClass = this.taint.effectClassOf(call);
    const score = this.riskScorer.score({
      sessionId: '',
      toolName: call.name,
      target: '',
      args: call.arguments,
    });
    this.calibrator.observe(effectClass, score, adverse);
  }
}
