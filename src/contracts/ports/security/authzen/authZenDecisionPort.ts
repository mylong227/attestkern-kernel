import type { AuthZenRequest } from './authZenRequest.ts';
import type { AuthZenDecisionResponse } from './authZenDecisionResponse.ts';

/**
 * AuthZEN 1.0 PEP↔PDP 端口（策略决策点）。
 *
 * 由宿主注入 OPA / Cedar / 自研 PDP 实现；内核只定义契约与 floor 组合语义，
 * 不内置任何策略语言。实现必须遵守：
 * - 属性缺失返回 `not-applicable` 或 `error`，不得脑补默认值放行；
 * - 评估异常返回 `error`（decision 应为 `deny` 或 `ask`），绝不静默 permit；
 * - `policyVersion` / `policyHash` 必填，让同一输入在不同策略版本下的差异可解释。
 */
export interface AuthZenDecisionPort {
  evaluate(request: AuthZenRequest): Promise<AuthZenDecisionResponse> | AuthZenDecisionResponse;
}
