import type { SessionEvent } from '../../runtime/event/sessionEvent.ts';
import type { ActionReceipt } from "../actionReceipt.ts";
import type { ExecutionCertificate } from "../executionCertificate.ts";

/** 单个会话的审计材料。 */
export interface AuditBundleSession {
  /** 会话 id（必须与事件/证书一致）。 */
  readonly sessionId: string;
  /** 完整事件流。 */
  readonly events: readonly SessionEvent[];
  /** 该会话的执行证书。 */
  readonly certificate: ExecutionCertificate;
  /** 该会话的回执链（可选；启用回执时给出）。 */
  readonly receipts?: readonly ActionReceipt[] | undefined;
}
