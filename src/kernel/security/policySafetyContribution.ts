import type { ModuleBinding } from '../../contracts/ports/composition/moduleBinding.ts';
import type { RuntimeModulePorts } from '../../contracts/ports/composition/runtimeModulePorts.ts';
import type { ServiceKeyLike } from '../../contracts/ports/runtime/serviceKeyLike.ts';
import { CtaAttestationBuilder } from './ctaAttestationBuilder.ts';
import { ConformalSnapshotIds } from './conformalSnapshotIds.ts';
import { ContextTaintEvaluator } from './contextTaintEvaluator.ts';
import { DelegationChainVerifier } from './delegationChainVerifier.ts';

/** 宿主审批和沙箱只绑定一次，策略判定服务按运行时分配。 */
export class PolicySafetyContribution {
  public static bind(
    sandbox: ServiceKeyLike<RuntimeModulePorts['sandbox']>,
    approvals: ServiceKeyLike<RuntimeModulePorts['approvals']>,
    build: RuntimeModulePorts['policySnapshotBuilder']['build'],
  ): ModuleBinding<keyof ReturnType<typeof PolicySafetyContribution.checks>> {
    return {
      requiredPorts: [sandbox, approvals], optionalPorts: [],
      installer: context => ({
        sandbox: context.port(sandbox), approvals: context.port(approvals),
        policySnapshotBuilder: { build },
        taintEvaluator: new ContextTaintEvaluator(),
        ctaAttestationBuilder: new CtaAttestationBuilder(),
        delegationChain: new DelegationChainVerifier(),
        conformalSnapshotId: new ConformalSnapshotIds(),
      }),
    };
  }

  public static checks(ports: Partial<Pick<RuntimeModulePorts, 'approvals' | 'sandbox' | 'policySnapshotBuilder' | 'taintEvaluator'
    | 'ctaAttestationBuilder' | 'delegationChain' | 'conformalSnapshotId'>>) {
    return {
      sandbox: typeof ports.sandbox?.check === 'function',
      approvals: typeof ports.approvals?.decide === 'function',
      policySnapshotBuilder: typeof ports.policySnapshotBuilder?.build === 'function',
      taintEvaluator: typeof ports.taintEvaluator?.accumulator === 'function' &&
        typeof ports.taintEvaluator.effectClassOf === 'function' && typeof ports.taintEvaluator.needsStepUp === 'function',
      ctaAttestationBuilder: typeof ports.ctaAttestationBuilder?.build === 'function',
      delegationChain: typeof ports.delegationChain?.verify === 'function' &&
        typeof ports.delegationChain.verifyWithTrust === 'function' && typeof ports.delegationChain.subsetOf === 'function',
      conformalSnapshotId: typeof ports.conformalSnapshotId?.snapshotId === 'function',
    };
  }
}
