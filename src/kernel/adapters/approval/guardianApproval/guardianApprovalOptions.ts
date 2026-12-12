import type { ModelPort } from "../../../../contracts/ports/model/model.ts";
import type { GuardianPreAllowRule } from "./guardianPreAllowRule.ts";

/** Guardian 审批选项。 */
export interface GuardianApprovalOptions {
  /** 用于 LLM 审查的模型端口（预检未命中时调用）。 */
  readonly model: ModelPort;
  /** 明确危险的预检规则（命中即 deny，不送 LLM）。可为子串短语（来自危险命令单一真源）或正则。 */
  readonly preDenyPatterns?: readonly (string | RegExp)[];
  /**
   * 明确安全的预检放行规则（命中即 allow，不送 LLM）。
   *
   * R5/p22-6：必须按工具绑定且显式锚定（见 {@link GuardianPreAllowRule}）——裸正则的
   * 「不收敛 + 不锚定」是本层最大的 fail-open 面。构造期校验不通过会抛 `RangeError`
   * （配置错误当场暴露，不静默退化成「命中前缀就放行」）。
   */
  readonly preAllowRules?: readonly GuardianPreAllowRule[];
}
