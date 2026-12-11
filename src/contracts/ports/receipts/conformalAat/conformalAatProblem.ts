import type { ConformalAatProblemCode } from './conformalAatProblemCode.ts';

/** 单条共形证据问题。 */
export interface ConformalAatProblem {
  readonly code: ConformalAatProblemCode;
  /** 出问题的 AAT 记录 id（无法定位到记录时省略）。 */
  readonly recordId?: string | undefined;
  /** 可读细节（含期望/实际）。 */
  readonly detail: string;
}
