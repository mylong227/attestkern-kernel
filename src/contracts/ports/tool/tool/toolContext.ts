import type { DelegationToken, DelegationUsage, DelegationTrustStore, DelegationRevocationPort } from '../../runtime/delegation.ts';
import type { AgentIdentityPort } from '../../runtime/agentIdentity.ts';
import type { TaintAttestation } from '../../security/contextTaint.ts';
import type { ModelInvoker } from '../../model/modelInvoker.ts';

/** 工具执行上下文。 */
export interface ToolContext {
  /** Host-owned, budgeted auxiliary model invocation for this turn. */
  readonly invokeModel?: ModelInvoker | undefined;
  readonly sessionId: string;
  readonly workspaceRoot: string;
  /** Host-owned subprocess environment; models cannot set this through tool arguments. */
  readonly environment?: Readonly<Record<string, string>> | undefined;
  /**
   * 会话取消信号（V2 取消传播，可选）：由 `StepToolExecutor` 从本会话取消令牌注入。
   * 长任务工具（subagent / run_workflow / run_goal）据此把取消下传子代，
   * 使父取消后子代尽快收尾；缺省 undefined＝调用方未接取消链。
   */
  readonly signal?: AbortSignal | undefined;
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
  /**
   * 会话 CapFlow 上下文供给（M112，可选）：内核执行器注入的**实时**闭包——返回本会话
   * 最近工具输出（recorder 同源，零滞后）与继承指令信道（派生会话经装配链携带）。
   * 长任务派生型工具（run_workflow resume 预检）据此做 CFI 检查：消除 storage
   * write-behind 滞后快照的时差（review-r18 P1-1）并贯通派生会话继承源（P2-1）。
   * 缺省 undefined = 调用方未接（直连 API 形态——工具层回退 storage 快照，滞后边界
   * 维持登记）。注（review-r19 P3-9）：闭包由内核执行器在派发时**统一覆盖**——宿主经
   * 自定义路径传入的同名字段在内核派发路径上不生效；闭包暴露本会话最近 10 条成功工具
   * 输出（各截 2KiB），与 delegation signer 同级敏感，工具实现不得外传。
   */
  readonly capflowSessionContext?:
    | (() => {
        readonly recentOutputs: readonly string[];
        readonly inheritedSources?: readonly string[] | undefined;
      })
    | undefined;
}
