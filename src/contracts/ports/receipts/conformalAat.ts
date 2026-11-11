/**
 * AAT 共形证据复核契约（M47）。
 *
 * 与 `AatExporter.verify` 分工：后者校验链/字段/时序（结构面），本复核器只校验
 * 「共形放行证据能否用包内校准单元重算」（语义面）。两者都通过才是完整复核。
 */

/** 共形证据复核问题码（机读；不抛裸异常）。 */
export type ConformalAatProblemCode =
  | 'CONFORMAL_FIELD_INVALID'
  | 'CONFORMAL_SNAPSHOT_MISSING'
  | 'CONFORMAL_SNAPSHOT_MISMATCH'
  | 'CONFORMAL_UNITS_MISSING'
  | 'CONFORMAL_UNITS_INVALID'
  | 'CONFORMAL_DIGEST_MISMATCH'
  | 'CONFORMAL_THRESHOLD_MISMATCH'
  | 'CONFORMAL_RISK_ABOVE_THRESHOLD'
  | 'CONFORMAL_RISK_SCORE_MISMATCH'
  | 'CONFORMAL_RISK_MODEL_MISMATCH';

/** 单条共形证据问题。 */
export interface ConformalAatProblem {
  readonly code: ConformalAatProblemCode;
  /** 出问题的 AAT 记录 id（无法定位到记录时省略）。 */
  readonly recordId?: string | undefined;
  /** 可读细节（含期望/实际）。 */
  readonly detail: string;
}

/** 共形证据复核结论。 */
export interface ConformalAatVerdict {
  readonly ok: boolean;
  readonly problems: readonly ConformalAatProblem[];
  /** 实际复核的共形决策数。 */
  readonly checkedDecisions: number;
  /** 包内校准快照数。 */
  readonly snapshots: number;
}
