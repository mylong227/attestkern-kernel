import type { DurableResumeProblemCode } from './durableResumeProblemCode.ts';

/** Durable 恢复裁决：能否安全 resume + 逐条机读原因。 */
export interface DurableResumeReport {
  /** 是否可安全恢复（全部守卫通过）。 */
  readonly canResume: boolean;
  readonly problems: readonly DurableResumeProblemCode[];
  /** 触发问题的 effectId 列表（便于定向人工核对）。 */
  readonly ambiguousEffects: readonly string[];
}
