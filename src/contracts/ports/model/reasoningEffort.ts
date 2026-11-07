/**
 * 推理强度七档（**单一来源**）。
 *
 * 2026-11-07 审计 P2：同一联合类型此前在五处各写一遍（配置文件、运行配置、适配器映射、
 * 推理预算、配置校验器），新增/改名一档要同步五处，漏一处就会出现「合法配置在适配器抛错」
 * 或「校验器不认」。
 */
export type ReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** 展示/校验用有序清单（与 {@link ReasoningEffort} 同步维护）。 */
export const REASONING_EFFORTS = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const satisfies readonly ReasoningEffort[];
