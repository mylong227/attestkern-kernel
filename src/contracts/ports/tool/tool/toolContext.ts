import type { DelegationToken } from '../../runtime/delegation/delegationToken.ts';
import type { DelegationUsage } from '../../runtime/delegation/delegationUsage.ts';
import type { DelegationTrustStore } from '../../runtime/delegation/delegationTrustStore.ts';
import type { DelegationRevocationPort } from '../../runtime/delegation/delegationRevocationPort.ts';
import type { AgentIdentityPort } from '../../runtime/agentIdentity/agentIdentityPort.ts';
import type { TaintAttestation } from '../../security/contextTaint/taintAttestation.ts';
import type { ModelInvoker } from '../../model/modelInvoker.ts';

/** 工具执行上下文。 */
export interface ToolContext {
  /** Host-owned, budgeted auxiliary model invocation for this turn. */
  readonly invokeModel?: ModelInvoker | undefined;
  readonly sessionId: string;
  /** 宿主为受限子任务绑定的父验证预算，工具参数无权指定。 */
  readonly verificationSessionId?: string;
  readonly verificationTurnId?: string;
  /** 本次派发前已核对的回合写入路径。null 表示跟踪失效，不能据此确认覆盖。 */
  readonly priorWritePaths?: readonly string[] | null;
  readonly workspaceRoot: string;
  /** Host-owned subprocess environment; models cannot set this through tool arguments. */
  readonly environment?: Readonly<Record<string, string>> | undefined;
  /**
   * 会话取消信号（V2 取消传播，可选）：由 `StepToolExecutor` 从本会话取消令牌注入。
   * 长任务工具（subagent / run_workflow / run_goal）据此把取消下传子代，
   * 使父取消后子代尽快收尾；缺省 undefined＝调用方未接取消链。
   */
  readonly signal?: AbortSignal | undefined;
  /** 当前请求允许发送进度时由宿主提供，仅在本次调用存活期间有效。 */
  readonly reportProgress?: ((progress: number, total?: number) => void) | undefined;
  /**
   * 委托令牌（可选）：子代理/工作流带父级衰减后的 token 执行时，工具层按
   * `authority.scopes` 再收窄一次（scope 不覆盖即拒）；缺省不约束。
   */
  readonly delegation?: DelegationToken | undefined;
  /** 委托令牌签发者身份（执行期再验签；缺省只校验 scope）。 */
  readonly delegationSigner?: AgentIdentityPort | undefined;
  /** 委托预算计数器（`maxCalls` 运行时扣减；缺省不计数）。 */
  readonly delegationUsage?: DelegationUsage | undefined;
  /** 跨 issuer 委托信任根（缺省只用 `delegationSigner` 单 issuer 验签）。 */
  readonly delegationTrust?: DelegationTrustStore | undefined;
  /** 委托吊销表。 */
  readonly delegationRevocations?: DelegationRevocationPort | undefined;
  /**
   * 本次调用的 CTA 信封（可选）：内核执行器在执行前构建，MCP 客户端据此在
   * `_meta.ctxIsolation` 透传给外部服务端。
   */
  readonly ctxIsolation?: TaintAttestation | undefined;
  /** 派生用量回灌（子代理/工作流）：把自身 token 用量交回父回合账本；缺省不计量。 */
  readonly onDerivedUsage?: ((tokens: number) => void) | undefined;
  /**
   * 会话 CapFlow 上下文供给（M112）：执行器注入的实时闭包（最近工具输出 + 继承源），
   * 派生型工具据此做 CFI 检查；缺省回退 storage 快照。闭包与 delegation signer 同级敏感。
   */
  readonly capflowSessionContext?:
    | (() => {
        readonly recentOutputs: readonly string[];
        readonly inheritedSources?: readonly string[] | undefined;
      })
    | undefined;
  /**
   * R1 挂起协议开关（可选）：执行器从装配注入（`ApprovalSuspendPolicy` 判定的单一值），
   * 提问型工具据此把「等回答超时」切成挂起而非丢弃。缺省 undefined = 按 env 判定。
   */
  readonly approvalSuspend?: boolean | undefined;
}
