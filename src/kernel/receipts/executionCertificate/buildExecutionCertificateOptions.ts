import type { ExecutionCertificateReceiptBinding } from "../../../contracts/ports/receipts/executionCertificate.ts";
import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import type { ToolDefinition } from '../../../contracts/ports/tool/tool/toolDefinition.ts';

/** 构造选项。 */
export interface BuildExecutionCertificateOptions {
  /** 完整事件流（同一会话）。 */
  readonly events: readonly SessionEvent[];
  /** 回执链尾摘要（可选；启用回执时传入）。 */
  readonly receipt?: ExecutionCertificateReceiptBinding | undefined;
  /** 本次暴露的工具定义（可选；只对 name/description/parameters 做 JCS 摘要）。 */
  readonly tools?: readonly ToolDefinition[] | undefined;
  /** 签发时刻（缺省当前时间；测试可注入）。 */
  readonly issuedAt?: string | undefined;
  /** 会话 id 覆盖（缺省取首条事件；空事件流必须显式给）。 */
  readonly sessionId?: string | undefined;
}
