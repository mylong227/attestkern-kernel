import type { CompactionState } from "../../../../contracts/ports/context/compactionState.ts";
import type { CompactionStateAuditResult } from "../compactionStateAudit.ts";

/**
 * 折叠段的摘要产物（`summarizeFolded` 的返回值，供 `finishCompaction` 拼装结果）。
 */
export interface FoldedSummary {
  /** 最终摘要文本（含台账；降级时为占位文本）。 */
  readonly summary: string;
  /** 摘要是否降级（占位 ⇒ 不写游标、不上抛 state）。 */
  readonly degraded: boolean;
  /** U2-1 状态审计结果（降级时不审计）。 */
  readonly stateAudit: CompactionStateAuditResult | undefined;
  /** 写回的压缩游标（降级时为 undefined）。 */
  readonly newState: CompactionState | undefined;
}
