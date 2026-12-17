import type { AuthZenRequest } from './authZenRequest.ts';
import type { AuthZenVerdict } from './authZenVerdict.ts';

/** AuthZEN PEP 组合裁决端口（由 floor + 已钉住的外部 PDP 实现）。 */
export interface AuthZenPolicyEvaluator {
  /** 对四元组请求给出最终裁决；非法输入/外部错误必须 fail-closed。 */
  decide(request: AuthZenRequest): Promise<AuthZenVerdict>;
}
