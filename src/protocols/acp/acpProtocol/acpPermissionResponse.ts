import type { AcpPermissionOutcome } from "./acpPermissionOutcome.ts";

/** session/request_permission 响应。 */
export interface AcpPermissionResponse {
  /** 用户决策。 */
  readonly outcome: AcpPermissionOutcome;
}
