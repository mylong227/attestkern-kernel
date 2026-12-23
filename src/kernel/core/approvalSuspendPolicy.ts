/**
 * R1 挂起协议开关的**唯一**判定入口（纪律 5：第二份手写即收敛）。
 *
 * 三处消费点（ToolGate `onApprovalTimeout`、CapFlow 审批、askUser 提问）此前各自直读
 * `ATTESTKERN_APPROVAL_SUSPEND`——本类把「是否挂起」收敛为单一实现。
 * 优先级为 **`FileConfig.approvalSuspend`（显式 true/false）> env 兜底**；阶段4-d-5 起
 * env 兜底在**启动期**由组合根 configFactory 解析进 `ResolvedConfig.approvalSuspend`
 * （core 不再读进程 env），本判定只看注入值：缺省 = false（超时 deny，既有行为）。
 */
export class ApprovalSuspendPolicy {
  private constructor() {}

  /**
   * 判定审批等待超时应挂起还是拒绝。
   * @param source 携带 `approvalSuspend` 声明式值的载体（ResolvedConfig / ToolCapflowDeps；
   *   字段为 `boolean | undefined`）。可缺省。
   * @returns true = 超时挂起（interrupted 收尾）；false = 超时 deny（既有行为）。
   */
  public static enabled(source?: { readonly approvalSuspend?: boolean | undefined } | undefined): boolean {
    return source?.approvalSuspend ?? false;
  }
}
