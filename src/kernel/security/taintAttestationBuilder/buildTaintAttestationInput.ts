import type { AgentIdentityPort } from '../../../contracts/ports/runtime/agentIdentity/agentIdentityPort.ts';
import type { ToolEffectClass } from '../../../contracts/ports/security/contextTaint/toolEffectClass.ts';
import type { ContextTaint } from '../contextTaint/contextTaint.ts';

/** 构建 CTA 信封的输入。 */
export interface BuildTaintAttestationInput {
  readonly taint: ContextTaint;
  readonly invocationId: string;
  readonly parentTraceRef: string;
  readonly toolEffectClass: ToolEffectClass;
  readonly stepUpReceiptHash?: string | undefined;
  /** 签发时钟（测试注入）。 */
  readonly now?: Date | undefined;
  /** TTL 秒（缺省 60，与草案示例/时钟容差一致）。 */
  readonly ttlSeconds?: number | undefined;
  /** 签名身份（可选；缺省未签名，复核如实标 missing signature 不伪造）。 */
  readonly signer?: AgentIdentityPort | undefined;
}
