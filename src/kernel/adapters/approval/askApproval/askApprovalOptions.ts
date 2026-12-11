import type { ApprovalDecision, ApprovalRequest } from "../../../../contracts/ports/runtime/approval.ts";

/** 请求批准档审批选项。 */
export interface AskApprovalOptions {
  /**
   * 询问回调（serve 路径传上行弹框端口；CLI 无交互面时传常量应答，如 `--approval-ask`）。
   * 未提供时非白名单请求一律 deny（fail-closed）。
   */
  readonly askHandler?: ((request: ApprovalRequest) => Promise<ApprovalDecision>) | undefined;
}
