import type { AcpPlanEntryStatus } from "./acpPlanEntryStatus.ts";

/** 计划项。 */
export interface AcpPlanEntry {
  /** 这一步要做什么。 */
  readonly content: string;
  /** 相对重要性。 */
  readonly priority: 'high' | 'medium' | 'low';
  /** 当前状态。 */
  readonly status: AcpPlanEntryStatus;
}
