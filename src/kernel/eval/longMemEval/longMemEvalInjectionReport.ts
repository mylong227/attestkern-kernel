import type { LongMemEvalReport } from "./longMemEvalReport.ts";

/** 注入模式汇总（M62）：拉取式报告 + 预算档位（供预算 vs recall@k 曲线）。 */
export interface LongMemEvalInjectionReport extends LongMemEvalReport {
  /** 本轮供给预算档位。 */
  readonly budget: { readonly maxSnippets: number; readonly maxTokens: number };
}
