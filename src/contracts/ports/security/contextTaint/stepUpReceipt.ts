import type { TaintSignature } from "./taintSignature.ts";

/** step-up 审批回执（独立于「本会话已批准」；绑定具体 requestDigest）。 */
export interface StepUpReceipt {
  readonly receiptId: string;
  readonly decisionId: string;
  readonly requestDigest: string;
  readonly approverId: string;
  readonly approvedAt: string;
  readonly expiresAt: string;
  /** 审批范围（工具名 / 资源前缀；空数组 = 未限定，仅对该请求有效）。 */
  readonly scope: readonly string[];
  readonly signature?: TaintSignature | undefined;
}
