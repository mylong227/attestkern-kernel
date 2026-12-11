import type { ActionReceipt } from "../../../contracts/ports/receipts/actionReceipt.ts";
import type { ExecutionCertificate } from "../../../contracts/ports/receipts/executionCertificate.ts";
import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';

/** 单个会话输入（构建包用）。 */
export interface AuditBundleRun {
  readonly events: readonly SessionEvent[];
  readonly receipts?: readonly ActionReceipt[] | undefined;
  /** 复用已构造证书（缺省按 events/receipts 重建）。 */
  readonly certificate?: ExecutionCertificate | undefined;
}
