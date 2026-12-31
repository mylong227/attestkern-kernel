import { AttestError, ErrorCode } from '../../../contracts/errors/attestError.ts';
import type { AuthZenPolicyConfig } from '../../../contracts/ports/security/authzen/authZenPolicyConfig.ts';
import type { AuthZenPolicyEvaluator } from '../../../contracts/ports/security/authzen/authZenPolicyEvaluator.ts';
import type { AuthZenRequest } from '../../../contracts/ports/security/authzen/authZenRequest.ts';
import type { AuthZenVerdict } from '../../../contracts/ports/security/authzen/authZenVerdict.ts';
import type { OrganizationPolicyReference } from '../../../contracts/ports/security/authzen/organizationPolicyReference.ts';
import { PolicyOrigin } from '../../../foundation/policyOrigin.ts';
import type { OrganizationPolicyRegistry } from './organizationPolicyRegistry.ts';

/** 冻结一次组织发布，撤销状态和时限在实际授权与执行前复查。 */
export class OrganizationPolicy implements AuthZenPolicyEvaluator {
  public readonly organization: OrganizationPolicyReference;
  private readonly active: () => boolean;

  public constructor(
    private readonly evaluator: AuthZenPolicyEvaluator,
    config: AuthZenPolicyConfig,
    dependencies: { readonly registry: OrganizationPolicyRegistry; readonly now: () => number },
  ) {
    const source = config.organization;
    const invalid = new AttestError(ErrorCode.CONFIG_ERROR, 'authZenPolicy 组织发布缺失、已失效或与已钉住的策略不一致');
    try {
      const reference = PolicyOrigin.normalized(source?.load());
      if (!source || !reference || reference.source === 'local' || reference.contentHash !== config.expectedPolicyHash
          || config.mode === 'evaluate-only') throw invalid;
      this.organization = reference;
      const isActive = source.isActive.bind(source);
      this.active = () => dependencies.now() < reference.expiresAt && isActive(reference) === true;
      if (!this.active()) throw invalid;
    } catch {
      throw invalid;
    }
    dependencies.registry.bind(source.registryDirectory, this.organization);
    Object.freeze(this);
  }

  public assertCurrent(): void {
    const denied = new AttestError(ErrorCode.PERMISSION_DENIED, '组织策略已失效或无法确认，须重新授权');
    try {
      if (this.active()) return;
    } catch {
      throw denied;
    }
    throw denied;
  }

  public async decide(request: AuthZenRequest): Promise<AuthZenVerdict> {
    this.assertCurrent();
    const verdict = await this.evaluator.decide(request);
    this.assertCurrent();
    const external = verdict.external;
    if (!external || external.status !== 'matched' || external.policyHash !== this.organization.contentHash
        || external.policyVersion !== this.organization.version) {
      throw new AttestError(ErrorCode.PERMISSION_DENIED, '组织策略裁决不属于已验证的发布版本');
    }
    return verdict;
  }
}
