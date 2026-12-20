import type { TaintAttestation } from './taintAttestation.ts';
import type { BuildTaintAttestationInput } from './buildTaintAttestationInput.ts';

/**
 * CTA 信封构建端口（阶段4-d-6-b，ADR-007 第 3 类）：污点快照 → 签名信封。
 *
 * 构建逻辑与 `TaintAttestationBuilder`（kernel/security）逐位同一（快照 id/摘要口径
 * 由实现保证与离线复核器一致）；core 只认本端口，由组合根装配。
 */
export interface CtaAttestationBuilderPort {
  /**
   * 构建一条 CTA 信封。
   * @param input 污点快照、调用 id、trace 锚、效果类、可选 step-up 哈希与签名身份。
   * @returns CTA 信封（可能未签名）。
   */
  build(input: BuildTaintAttestationInput): TaintAttestation;
}
