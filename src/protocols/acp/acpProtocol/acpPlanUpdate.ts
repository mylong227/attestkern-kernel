import type { AcpPlanEntry } from "./acpPlanEntry.ts";

/** 计划更新（每次都必须给全量条目）。 */
export interface AcpPlanUpdate {
  /** 判别字段。 */
  readonly sessionUpdate: 'plan';
  /** 全量计划条目。 */
  readonly entries: readonly AcpPlanEntry[];
}
