import type { AgentIdentityPort } from '../../runtime/agentIdentity/agentIdentityPort.ts';
import type { ToolEffectClass } from './toolEffectClass.ts';
import type { TaintSnapshot } from './taintSnapshot.ts';

/** 构建 CTA 信封的输入（阶段4-d-6-b 真源迁 contracts；污点状态取只读快照接口）。 */
export interface BuildTaintAttestationInput {
  /** 污点状态快照（实现读 level / chunkCount / truncated / 两个摘要）。 */
  readonly taint: TaintSnapshot;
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
