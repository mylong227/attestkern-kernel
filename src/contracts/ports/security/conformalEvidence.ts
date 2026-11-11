/**
 * 共形放行证据契约（M47）：`CalibratedApprovalPort` 与执行层之间的**窄通道**。
 *
 * 为什么需要独立证据通道：`ApprovalPort.decide` 只返回 `allow | deny`，执行层看不到
 * 「这声 allow 是策略放行还是统计放行」。放行装饰器把证据按 `(sessionId, toolCallId)`
 * 暂存，执行器在门禁返回后**取走即删**，再写进 AAT 决策记录与校准快照。
 *
 * 证据只在「确实发生共形放行」时存在；未启用 / 校准不足 / 超阈一律不产生证据。
 */
import type { CalibrationUnit } from './calibrationUnit.ts';
import type { ToolEffectClass } from './contextTaint.ts';
import type { RiskFeatures } from './toolIntent.ts';

/** 一次共形放行的完整证据（决策字段 + 可重算阈值所需的单元）。 */
export interface ConformalDecisionEvidence {
  /** 会话 id（证据隔离键）。 */
  readonly sessionId: string;
  /** 工具调用 id（与 `decision.toolCallId` 同源）。 */
  readonly toolCallId: string;
  /** 工具名。 */
  readonly toolName: string;
  /** 效果类（分层的校准面）。 */
  readonly effectClass: ToolEffectClass;
  /** 本次调用的确定性风险分。 */
  readonly riskScore: number;
  /** 放行阈值（判据 `riskScore < threshold`）。 */
  readonly threshold: number;
  /** 该类风险预算 α。 */
  readonly alpha: number;
  /** M45 全类合并校准集摘要（日志连续性）。 */
  readonly calibrationDigest: string;
  /** 该效果类校准单元摘要（离线重算口径）。 */
  readonly classDigest: string;
  /** 该类校准单元数。 */
  readonly unitCount: number;
  /** 最少校准单元数（离线复核的下界）。 */
  readonly minCalibration: number;
  /** 放行瞬间三类校准单元（全类摘要与类摘要都由它可重算）。 */
  readonly unitsByClass: Readonly<Record<ToolEffectClass, readonly CalibrationUnit[]>>;
  /** 风险分实际使用的特征向量（离线重算 riskScore）。 */
  readonly riskFeatures: RiskFeatures;
  /** 风险权重模型摘要（权重文件变化时旧证据不可复核，fail-closed）。 */
  readonly riskModelDigest: string;
}

/**
 * 共形证据源：执行层在门禁返回后按调用取走证据。
 *
 * `takeEvidence` 必须**取走即删**（一次放行只对应一条决策记录），实现需有界，
 * 防止未消费的证据在进程内滞留。
 */
export interface ConformalEvidenceSource {
  /**
   * 取走一次调用的放行证据。
   * @param sessionId 会话 id。
   * @param toolCallId 工具调用 id。
   * @returns 证据；未发生共形放行时为 undefined。
   */
  takeEvidence(sessionId: string, toolCallId: string): ConformalDecisionEvidence | undefined;

  /**
   * 丢弃某会话尚未被消费的证据（可选；执行器在每批开始调用）。
   *
   * 为什么需要：端口是进程级长生命周期的；异常/取消可能留下未消费证据，
   * 后续回合若复用同一 `toolCallId` 会把旧证据错配到新决策。
   * @param sessionId 会话 id。
   * @returns 无返回值。
   */
  discardSession?(sessionId: string): void;
}
