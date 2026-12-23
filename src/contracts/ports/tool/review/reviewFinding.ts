import type { ReviewSeverity } from './reviewSeverity.ts';

/** 一条审查发现。 */
export interface ReviewFinding {
  readonly severity: ReviewSeverity;
  /** 文件路径（diff 内的路径）。 */
  readonly file: string;
  /** 行号（可选）。 */
  readonly line?: number | undefined;
  /** 问题描述。 */
  readonly issue: string;
  /** 证据（触发条件/代码片段/测试输出）。 */
  readonly evidence: string;
  /** 建议（可选）。 */
  readonly suggestion?: string | undefined;
}
