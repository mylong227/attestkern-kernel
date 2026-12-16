import type { AatReliabilitySummary } from '../../../contracts/ports/receipts/aat/aatReliabilitySummary.ts';
import type { ActionReceipt } from "../../../contracts/ports/receipts/actionReceipt.ts";
import type { ExecutionGraph } from "../../../contracts/ports/receipts/executionGraph.ts";
import type { EvidenceEnvelope } from "../../../contracts/ports/receipts/evidenceEnvelope.ts";
import type { AuditBundleRun } from "./auditBundleRun.ts";

/** 构建选项。 */
export interface BuildAuditBundleOptions {
  readonly runs: readonly AuditBundleRun[];
  readonly graph?: ExecutionGraph | undefined;
  /** issuer 全局回执链（跨会话共享；证书绑定按前缀在链中核对）。 */
  readonly receipts?: readonly ActionReceipt[] | undefined;
  readonly exportedAt?: string | undefined;
  /** 可选：可靠性报告摘要（写入包级 `reliability`）。 */
  readonly reliability?: AatReliabilitySummary | undefined;
  readonly evidence?: EvidenceEnvelope | undefined;
}
