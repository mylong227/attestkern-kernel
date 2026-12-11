import type { AgentIdentityPort } from "../../../../contracts/ports/runtime/agentIdentity.ts";
import type { CtaMode, StepUpPort } from "../../../../contracts/ports/security/contextTaint.ts";
import { AuditRecorder } from "../../../receipts/auditRecorder.ts";

/** 构造 CTA 执行器的依赖（全部由 StepToolExecutor 注入）。 */
export interface StepCtaEnforcerOptions {
  readonly mode: CtaMode;
  readonly audit?: AuditRecorder | undefined;
  readonly stepUp?: StepUpPort | undefined;
  readonly signer?: AgentIdentityPort | undefined;
}
