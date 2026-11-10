/**
 * 校准放行审批端口（M45）：`ApprovalPort` 装饰器——**唯一的统计放权点**。
 *
 * ## 行为
 *
 * `decide()` 先算确定性风险分（`ToolRiskScorer`），查本效果类的共形阈值：
 * - 校准充分且 `score < threshold` ⇒ **直接放行**（不咨询内层审批——这正是放权）；
 *   放行证据经 `onRelax` 回调上交（结构化日志 / 离线重算口径见 `AutonomyCalibrator`）。
 * - 其余一切情形（未启用 / 校准不足 / 预算不可达 / 分数超阈）⇒ **逐字节透传内层端口**
 *   ——静态策略的拒绝与人工审批语义完全不变。
 *
 * ## 绝对面（本层永不放松）
 *
 * 沙箱拒绝、计划态拦截、provenance/CTA enforce、委托拒绝、显式规则 deny、提权沙箱
 * fail-closed 都在 ToolGate 的其他门禁层生效——本装饰器只作用于「审批升级」这一档，
 * 放行的调用照常经过沙箱/RBAC/监督否决。
 *
 * @param inner 被装饰的审批端口（策略层裁决）。
 */

import { log } from '../../util/logger.ts';
import { ContextTaint } from '../../security/contextTaint.ts';
import { ToolRiskScorer } from '../../security/toolRiskScorer.ts';
import {
  AutonomyCalibrator,
  type CalibrationEffectClass,
  type CalibrationSnapshot,
} from '../../security/autonomyCalibrator.ts';
import type { ApprovalDecision, ApprovalPort, ApprovalRequest } from '../../../contracts/ports/runtime/approval.ts';
import type { ToolCall } from '../../../contracts/ports/tool/tool.ts';
import type { CalibrationFeed } from '../../../contracts/ports/security/calibrationFeed.ts';

/** 一次校准放行的证据（结构化日志与离线复核的共同口径）。 */
export interface ConformalRelaxationEvidence {
  /** 会话 id。 */
  readonly sessionId: string;
  /** 工具名。 */
  readonly toolName: string;
  /** 效果类。 */
  readonly effectClass: CalibrationEffectClass;
  /** 风险分。 */
  readonly riskScore: number;
  /** 放行阈值（score < threshold）。 */
  readonly threshold: number;
  /** 该类风险预算 α。 */
  readonly alpha: number;
  /** 校准集摘要（阈值可由它离线重算）。 */
  readonly calibrationDigest: string;
}

/** 校准放行端口装配项。 */
export interface CalibratedApprovalOptions {
  /** 校准运行时（吸收单元 + 维护阈值）。 */
  readonly calibrator: AutonomyCalibrator;
  /** 各类 α 预算（证据里带回）。 */
  readonly alphaOf: (effectClass: CalibrationEffectClass) => number;
  /** 放行证据回调（缺省只写结构化日志）。 */
  readonly onRelax?: ((evidence: ConformalRelaxationEvidence) => void) | undefined;
}

export class CalibratedApprovalPort implements ApprovalPort, CalibrationFeed {
  /** 端口名（门禁日志归因用：内层名 + 校准放行标记）。 */
  public readonly name: string;
  /** 校准运行时。 */
  private readonly calibrator: AutonomyCalibrator;
  /** 各类 α 预算。 */
  private readonly alphaOf: (effectClass: CalibrationEffectClass) => number;
  /** 放行证据回调。 */
  private readonly onRelax: ((evidence: ConformalRelaxationEvidence) => void) | undefined;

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
    this.alphaOf = options.alphaOf;
    this.onRelax = options.onRelax;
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
      const snapshot: CalibrationSnapshot = this.calibrator.snapshot();
      const evidence: ConformalRelaxationEvidence = {
        sessionId: request.sessionId,
        toolName: request.toolName,
        effectClass,
        riskScore,
        threshold: calibrated.threshold,
        alpha: this.alphaOf(effectClass),
        calibrationDigest: snapshot.digest,
      };
      log.info('approval.conformal.relaxed', {
        sessionId: evidence.sessionId,
        tool: evidence.toolName,
        class: evidence.effectClass,
        riskScore: evidence.riskScore,
        threshold: evidence.threshold,
        alpha: evidence.alpha,
        calibrationDigest: evidence.calibrationDigest,
      });
      this.onRelax?.(evidence);
      return 'allow';
    }
    return this.inner.decide(request);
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
