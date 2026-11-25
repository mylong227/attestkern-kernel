import type { ConformalAatProblem } from "./conformalAatProblem.ts";

/** 共形证据复核结论。 */
export interface ConformalAatVerdict {
  readonly ok: boolean;
  readonly problems: readonly ConformalAatProblem[];
  /** 实际复核的共形决策数。 */
  readonly checkedDecisions: number;
  /** 包内校准快照数。 */
  readonly snapshots: number;
}
