
import type { PolicyRuleRef } from "./policySnapshot/policyRuleRef.ts";
import type { OrganizationPolicyReference } from '../security/authzen/organizationPolicyReference.ts';
export type { PolicyRuleRef } from "./policySnapshot/policyRuleRef.ts";

/** 一次会话开始时生效的策略快照。 */
export interface PolicySnapshot {
  /** 由 policy_origin 规则绑定。旧记录缺失时保持未知。 */
  readonly origin?: OrganizationPolicyReference | { readonly source: 'local' } | undefined;
  /** 结构版本；升级字段时 bump。 */
  readonly schemaVersion: 1;
  /** 按 `ruleId` 排序的规则摘要。 */
  readonly rules: readonly PolicyRuleRef[];
  /** `JCS(rules)` 的 SHA-256（小写十六进制）；无规则时也是稳定值。 */
  readonly snapshotHash: string;
}
