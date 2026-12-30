import type { AttestConfig } from '../../../contracts/ports/config/attestConfig.ts';
import type { CapFlowConfig } from '../../../contracts/ports/config/capflowConfig.ts';
import { ENV } from '../../../contracts/ports/config/envName.ts';
import { AttestError, ErrorCode } from '../../../contracts/errors/attestError.ts';
import type { AuthZenPolicyConfig } from '../../../contracts/ports/security/authzen/authZenPolicyConfig.ts';
import type { AuthZenPolicyEvaluator } from '../../../contracts/ports/security/authzen/authZenPolicyEvaluator.ts';
import { AuthZenCoreFloor } from '../../adapters/policy/authZenCoreFloor.ts';
import { AuthZenFloorPolicy } from '../api/authorization.ts';
import { EnforcementModeResolver } from '../../core/api/enforcement.ts';
import { CapabilityLedger } from '../capabilityLedger.ts';
import { CapFlowPolicy } from '../capflowPolicy.ts';
import { egressPolicy } from '../egressPolicy.ts';
import { SsrfPolicy, type SsrfPolicyConfig } from '../ssrfPolicy.ts';
import { OrganizationPolicy } from './organizationPolicy.ts';
import { OrganizationPolicyRegistry } from './organizationPolicyRegistry.ts';

/** 每次安装只为当前代理树创建一份策略执行状态。路径边界沿用启动层的工作区解析器。 */
export class AgentPolicyInstaller {
  public constructor(
    private readonly resolvePath: (field: string, path: string, workspaceRoot: string) => string,
    private readonly releases = { registry: new OrganizationPolicyRegistry(), now: Date.now },
  ) {}

  public install(
    input: Pick<AttestConfig, 'workspaceRoot' | 'authZenPolicy' | 'capflow' | 'ssrfPolicy' | 'promptInjectionGuard' | 'auditRecords'>,
    env: Readonly<NodeJS.ProcessEnv>,
  ) {
    if (input.authZenPolicy?.organization !== undefined && input.auditRecords !== true) {
      throw new AttestError(ErrorCode.CONFIG_ERROR, 'authZenPolicy 组织策略必须启用 auditRecords');
    }
    const authZenEvaluator = this.authorization(input.authZenPolicy);
    const capflow = this.capflowConfig(input.capflow, input.workspaceRoot);
    const shared = capflow?.mode === undefined || capflow.mode === 'off'
      ? {}
      : { capflowAssessor: new CapFlowPolicy(capflow.mode, capflow.policyPath, new CapabilityLedger()) };
    const ssrfPolicy = this.networkPolicy(input.ssrfPolicy, env);
    return {
      ssrfPolicy,
      seed: { ...shared, ssrf: { policy: SsrfPolicy.resolveSsrfPolicy(ssrfPolicy) } },
      resolved: {
        ...shared,
        capflow,
        ...(authZenEvaluator !== undefined ? { authZenEvaluator } : {}),
        promptInjectionGuard: typeof input.promptInjectionGuard === 'string'
          ? EnforcementModeResolver.modeOf(input.promptInjectionGuard)
          : input.promptInjectionGuard,
      },
    };
  }

  /** 即使关闭执行，也校验声明的路径。只读声明不持有运行中的台账。 */
  private capflowConfig(config: CapFlowConfig | undefined, workspaceRoot: string): CapFlowConfig | undefined {
    if (config?.policyPath === undefined) return config;
    const policyPath = this.resolvePath('capflow.policyPath', config.policyPath, workspaceRoot);
    return Object.freeze({ ...config, policyPath });
  }

  /** 自管代理启动后只在本次安装的端点上写回端口和令牌，父子工具共用该端点。 */
  private networkPolicy(config: SsrfPolicyConfig | undefined, env: Readonly<NodeJS.ProcessEnv>) {
    if (config?.networkEgress === undefined && env[ENV.egressProxy] !== '1') return config;
    const networkEgress = {
      allowedHosts: egressPolicy.list(env[ENV.egressAllowHosts]),
      ...config?.networkEgress,
    };
    return Object.freeze({ ...config, networkEgress });
  }

  private authorization(config: AuthZenPolicyConfig | undefined): AuthZenPolicyEvaluator | undefined {
    if (config === undefined) return undefined;
    if (typeof config?.decisionPort?.evaluate !== 'function') {
      throw new AttestError(ErrorCode.CONFIG_ERROR, 'authZenPolicy 需要 decisionPort.evaluate 和有效的 expectedPolicyHash');
    }
    const policy = new AuthZenFloorPolicy(new AuthZenCoreFloor(), config.decisionPort, config);
    if (!policy.optionsValid) throw new AttestError(ErrorCode.CONFIG_ERROR, 'authZenPolicy 档位或 expectedPolicyHash 非法');
    return config.organization === undefined ? policy : new OrganizationPolicy(policy, config, this.releases);
  }
}
