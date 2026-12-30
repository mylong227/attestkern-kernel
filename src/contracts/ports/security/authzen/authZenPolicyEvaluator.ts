import type { AuthZenRequest } from './authZenRequest.ts';
import type { AuthZenVerdict } from './authZenVerdict.ts';
import type { OrganizationPolicyReference } from './organizationPolicyReference.ts';

/** AuthZEN PEP 组合裁决端口（由 floor + 已钉住的外部 PDP 实现）。 */
export interface AuthZenPolicyEvaluator {
  readonly organization?: OrganizationPolicyReference | undefined;
  /** 使用已验证快照，逾期或撤权则拒绝后续派发。 */
  assertCurrent?(): void;
  /** 对四元组请求给出最终裁决；非法输入/外部错误必须 fail-closed。 */
  decide(request: AuthZenRequest): Promise<AuthZenVerdict>;
}
