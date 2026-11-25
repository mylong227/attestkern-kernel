
/** 规划模式审批选项。 */
export interface PlanApprovalOptions {
  /** 额外放行的只读工具名（用户可扩展白名单）。 */
  readonly extraAllowedTools?: readonly string[];
}
