import type { ReviewFinding } from "./reviewFinding.ts";

/** 审查结果。 */
export interface ReviewReport {
  /** 是否成功完成审查（模型/解析失败为 false）。 */
  readonly ok: boolean;
  /** 结构化发现（解析失败时为空）。 */
  readonly findings: readonly ReviewFinding[];
  /** 原始模型输出（审计/调试用）。 */
  readonly raw: string;
}
