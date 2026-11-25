import type { LongTaskSpec } from "./longTaskSpec.ts";

/** 任务校验结果。 */
export interface LongTaskValidation {
  /** 是否通过。 */
  readonly ok: boolean;
  /** 不通过原因（逐条可读）。 */
  readonly errors: readonly string[];
  /** 通过时的规范化任务；失败时 undefined。 */
  readonly spec: LongTaskSpec | undefined;
}
