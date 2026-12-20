import type { AuditRecorderPort } from '../../../../contracts/ports/receipts/auditRecorderPort.ts';
import type { AgentIdentityPort } from '../../../../contracts/ports/runtime/agentIdentity/agentIdentityPort.ts';
import type { CtaMode } from '../../../../contracts/ports/security/contextTaint/ctaMode.ts';
import type { StepUpPort } from '../../../../contracts/ports/security/contextTaint/stepUpPort.ts';
import type { CtaAttestationBuilderPort } from '../../../../contracts/ports/security/contextTaint/ctaAttestationBuilderPort.ts';
import type { TaintEvaluatorPort } from '../../../../contracts/ports/security/contextTaint/taintEvaluatorPort.ts';

/** 构造 CTA 执行器的依赖（全部由 StepToolExecutor 注入）。 */
export interface StepCtaEnforcerOptions {
  readonly mode: CtaMode;
  readonly audit?: AuditRecorderPort | undefined;
  readonly stepUp?: StepUpPort | undefined;
  readonly signer?: AgentIdentityPort | undefined;
  /** 污点评估端口（阶段4-d-6-b）：mode ≠ off 时必注入（缺省 fail-closed）。 */
  readonly taintEvaluator?: TaintEvaluatorPort | undefined;
  /** CTA 信封构建端口（阶段4-d-6-b）：mode ≠ off 时必注入（缺省 fail-closed）。 */
  readonly attestationBuilder?: CtaAttestationBuilderPort | undefined;
}
