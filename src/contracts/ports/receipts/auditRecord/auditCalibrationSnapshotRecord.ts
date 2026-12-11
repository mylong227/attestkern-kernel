import type { ToolEffectClass } from '../../security/contextTaint/toolEffectClass.ts';

/**
 * 校准快照记录（M47）：只放**小元数据**，单元本体在 `calibration_units` 会话事件里。
 *
 * 快照 id 绑定类单元 + α + 最小校准量 + 全类摘要；审计链不哈希单元数组，
 * 因此每回合 `AuditRecorder.fromSink` 的成本与校准集大小无关。
 */
export interface AuditCalibrationSnapshotRecord {
  readonly kind: 'calibration_snapshot';
  readonly at: string;
  /** 快照 id = SHA-256(JCS({effectClass, alpha, minCalibration, units, globalDigest}))。 */
  readonly snapshotId: string;
  readonly effectClass: ToolEffectClass;
  readonly alpha: number;
  /** 最少校准单元数（复核下界）。 */
  readonly minCalibration: number;
  /** 该类校准单元数（单元本体见 `calibration_units` 事件）。 */
  readonly unitCount: number;
  /** 该类单元摘要 = SHA-256(JCS(该类 units))。 */
  readonly digest: string;
  /** 全类合并摘要 = `AutonomyCalibrator.snapshot().digest`（可由 unitsByClass 重算）。 */
  readonly globalDigest: string;
  /** 该快照算出的阈值（与决策阈值互相印证）。 */
  readonly threshold: number;
}
