import type { CtaAttestationBuilderPort } from '../../contracts/ports/security/contextTaint/ctaAttestationBuilderPort.ts';
import type { TaintAttestation } from '../../contracts/ports/security/contextTaint/taintAttestation.ts';
import type { BuildTaintAttestationInput } from '../../contracts/ports/security/contextTaint/buildTaintAttestationInput.ts';
import { TaintAttestationBuilder } from './taintAttestationBuilder.ts';

/**
 * CTA 信封构建端口实现（阶段4-d-6-b，ADR-007 第 3 类）：委托 `TaintAttestationBuilder.build`。
 *
 * 口径与 `TaintAttestationBuilder.verify` / AAT 离线复核逐位同一；签名经
 * `AgentIdentityPort`（无本地 node 依赖），摘要经污点快照接口。
 */
export class CtaAttestationBuilder implements CtaAttestationBuilderPort {
  /** {@inheritdoc CtaAttestationBuilderPort.build} */
  public build(input: BuildTaintAttestationInput): TaintAttestation {
    return TaintAttestationBuilder.build(input);
  }
}
