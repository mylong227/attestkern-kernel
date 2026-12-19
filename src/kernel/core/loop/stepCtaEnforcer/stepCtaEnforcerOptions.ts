import type { AuditRecorderPort } from '../../../../contracts/ports/receipts/auditRecorderPort.ts';
import type { AgentIdentityPort } from '../../../../contracts/ports/runtime/agentIdentity/agentIdentityPort.ts';
import type { CtaMode } from '../../../../contracts/ports/security/contextTaint/ctaMode.ts';
import type { StepUpPort } from '../../../../contracts/ports/security/contextTaint/stepUpPort.ts';

/** 构造 CTA 执行器的依赖（全部由 StepToolExecutor 注入）。 */
export interface StepCtaEnforcerOptions {
  readonly mode: CtaMode;
  readonly audit?: AuditRecorderPort | undefined;
  readonly stepUp?: StepUpPort | undefined;
  readonly signer?: AgentIdentityPort | undefined;
}
