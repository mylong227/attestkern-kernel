import { createHash } from 'node:crypto';
import type { AuthZenDecisionPort } from '../../../contracts/ports/security/authzen/authZenDecisionPort.ts';
import type { AuthZenDecisionResponse } from '../../../contracts/ports/security/authzen/authZenDecisionResponse.ts';
import type { AuthZenRequest } from '../../../contracts/ports/security/authzen/authZenRequest.ts';

/**
 * 内核固定 floor：只对已通过形状守卫的请求给 permit。
 *
 * 真正不可覆盖的审批/沙箱/计划/监督门禁仍在内置 ToolGate；外部 AuthZEN PDP 只能在此基础上
 * 收紧（deny / ask），不能覆盖或跳过内置门禁。该 floor 的职责是提供 AuthZEN 组合器的
 * 代码固定基线，并由 AuthZenFloorPolicy 保证外部响应不能放宽它。
 */
export class AuthZenCoreFloor implements AuthZenDecisionPort {
  private static readonly POLICY_VERSION = 'attestkern-core-floor-v1';
  private static readonly POLICY_HASH = createHash('sha256')
    .update(AuthZenCoreFloor.POLICY_VERSION, 'utf8').digest('hex');

  /** 合法请求固定 permit；请求语义由 AuthZenRequestGuard 在组合器最前面 fail-closed。 */
  public async evaluate(_request: AuthZenRequest): Promise<AuthZenDecisionResponse> {
    return {
      decision: 'permit',
      status: 'matched',
      reasons: ['内置 ToolGate floor 放行；外部策略仅可收紧'],
      policyVersion: AuthZenCoreFloor.POLICY_VERSION,
      policyHash: AuthZenCoreFloor.POLICY_HASH,
    };
  }
}
