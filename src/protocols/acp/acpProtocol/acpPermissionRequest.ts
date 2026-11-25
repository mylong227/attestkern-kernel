import type { AcpPermissionOption } from "./acpPermissionOption.ts";
import type { AcpToolCallUpdate } from "./acpToolCallUpdate.ts";

/** session/request_permission 请求。 */
export interface AcpPermissionRequest {
  /** 会话 id。 */
  readonly sessionId: string;
  /** 需要授权的工具调用。 */
  readonly toolCall: AcpToolCallUpdate;
  /** 可选项（至少包含 allow_once / reject_once）。 */
  readonly options: readonly AcpPermissionOption[];
}
