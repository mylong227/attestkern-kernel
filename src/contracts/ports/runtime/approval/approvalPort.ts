import type { ApprovalDecision } from './approvalDecision.ts';
import type { ApprovalRequest } from './approvalRequest.ts';

/** 审批端口：人工/策略/LLM 审查的统一插口（fail-closed 由调用方保证）。 */
export interface ApprovalPort {
  readonly name: string;
  /**
   * **行为自述**：本端口是否对「未被更具体规则拒绝的任意调用」放行（可选，2026-12-12 CR）。
   *
   * 为什么不能只看 `name`：组合守卫（`AdapterCombinationGuard`）要拦「放权审批 × 非隔离沙箱」，
   * 而 `RuleApproval` 在 `defaultDecision: 'allow'` 时行为等价 `AutoApproval`，名字却是 `rules`——
   * 按名字判定会把这个危险组合静默放过。实现方必须如实声明：放行语义变化时同步改这个位。
   *
   * **守卫口径（2026-12-12 R4/p01-1）**：字段仍为可选（不破坏第三方/协议层编译），但
   * 「无 `delegate`、名字不在仓内已知叶子集合、且未显式声明本字段」的端口会被按**保守
   * （视为放权）**处理——与非隔离沙箱组合时装配期即抛 CONFIG_ERROR 要求显式声明。
   * 即：`undefined` 不再等于「不放权」，而是「未自述，需要显式表态」。
   */
  readonly permitsEverything?: boolean | undefined;
  decide(request: ApprovalRequest): Promise<ApprovalDecision>;
  /**
   * 撤销一次仍在等待的裁决（可选）。
   *
   * 调用方超时放弃等待后调用：实现方应保证**迟到裁决不被缓存/不被复用**。
   * 不实现即视为「无缓存语义」，行为不变。
   * @param request 已放弃等待的审批请求。
   */
  discard?(request: ApprovalRequest): void;

  /**
   * 注入一次挂起裁决的最终结论（可选，R1 一等 interrupt/resume）。
   *
   * 语义与 `decide` 相同（放行/拒绝），但走**独立通道**：实现方应把
   * `resumeToken` 与挂起现场绑定（防伪造），且该结论**不进缓存装饰器**
   * （单次挂起的裁决不得预支给后续调用——与 discard 的防预支语义同源）。
   * 恢复入口（Agent.resumeSuspended）在 approve/deny 时调用；实现方未提供时
   * 恢复入口降级为「审计 + 模型回灌」形态（见 ResumeCommandResolver）。
   * @param request 原审批请求（与挂起现场同 callId）。
   * @param decision 最终裁决。
   * @param resumeToken 挂起事件下发的令牌（原样带回；实现方校验不符即拒绝）。
   */
  complete?(request: ApprovalRequest, decision: ApprovalDecision, resumeToken: string): Promise<void>;
}
