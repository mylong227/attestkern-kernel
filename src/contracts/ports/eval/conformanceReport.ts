import type { ConformanceProblemCode } from './conformanceProblemCode.ts';

/** conformance 比对结果：ok + 逐条机读问题。 */
export interface ConformanceReport {
  readonly ok: boolean;
  readonly problems: readonly {
    readonly code: ConformanceProblemCode;
    readonly check: string;
    readonly detail: string;
  }[];
  /** 本次观察的检查项总数。 */
  readonly checks: number;
  /** 预期失败项的命中数（确实失败）。 */
  readonly expectedFailuresConfirmed: number;
}
