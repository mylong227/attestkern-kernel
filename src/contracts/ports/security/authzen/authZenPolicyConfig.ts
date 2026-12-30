import type { AuthZenDecisionPort } from './authZenDecisionPort.ts';
import type { AuthZenFloorMode } from './authZenFloorMode.ts';
import type { OrganizationPolicyReference } from './organizationPolicyReference.ts';

/** AuthZEN 运行时策略配置：外部 PDP 必须带预期策略包摘要，默认 strict 身份钉住。 */
export interface AuthZenPolicyConfig {
  /** 仅受信宿主注入。load 校验真实发布来源，isActive 同步查询本地撤销状态。 */
  readonly organization?: {
    /** 宿主管理的持久化目录，多运行时共享且不得允许项目或模型改写。 */
    readonly registryDirectory: string;
    load(): OrganizationPolicyReference;
    isActive(reference: OrganizationPolicyReference): boolean;
  } | undefined;
  /** 宿主注入的外部 PDP（OPA/Cedar 网关等）。 */
  readonly decisionPort: AuthZenDecisionPort;
  /** 执行或影子模式；缺省 enforce。 */
  readonly mode?: AuthZenFloorMode | undefined;
  /** 外部评估出错回退；缺省 deny，绝不 permit。 */
  readonly onExternalError?: 'deny' | 'ask' | undefined;
  /** 预期策略包 SHA-256；外部响应摘要不一致即 fail-closed。 */
  readonly expectedPolicyHash: string;
  /** 策略组合器审计名称。 */
  readonly name?: string | undefined;
}
