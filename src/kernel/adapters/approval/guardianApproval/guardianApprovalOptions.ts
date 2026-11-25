import type { ModelPort } from "../../../../contracts/ports/model/model.ts";

/** Guardian 审批选项。 */
export interface GuardianApprovalOptions {
  /** 用于 LLM 审查的模型端口（预检未命中时调用）。 */
  readonly model: ModelPort;
  /** 明确危险的预检规则（命中即 deny，不送 LLM）。可为子串短语（来自危险命令单一真源）或正则。 */
  readonly preDenyPatterns?: readonly (string | RegExp)[];
  /** 明确安全的正则白名单（命中即 allow，不送 LLM）。 */
  readonly preAllowPatterns?: readonly RegExp[];
}
