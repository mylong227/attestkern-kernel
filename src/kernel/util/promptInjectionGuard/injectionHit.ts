import type { InjectionSeverity } from "./injectionSeverity.ts";

export interface InjectionHit {
  /** 命中规则的正则源（用于可观测 / 审计）。 */
  readonly pattern: string;
  /** 命中片段（截断，避免把注入内容原样回显）。 */
  readonly snippet: string;
  /** 规则强度（强规则恒拦；弱规则按来源阈值累计）。 */
  readonly severity: InjectionSeverity;
}
