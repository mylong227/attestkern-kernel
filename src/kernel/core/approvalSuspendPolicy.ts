import { KernelEnv } from '../config/kernelEnv.ts';
import { ENV } from '../../contracts/ports/config/envName.ts';

/**
 * R1 挂起协议开关的**唯一**判定入口（纪律 5：第二份手写即收敛）。
 *
 * 三处消费点（ToolGate `onApprovalTimeout`、CapFlow 审批、askUser 提问）此前各自直读
 * `ATTESTKERN_APPROVAL_SUSPEND`——本类把「是否挂起」收敛为单一实现，并补上声明式配置入口：
 * 优先级为 **`FileConfig.approvalSuspend`（显式 true/false）> `ATTESTKERN_APPROVAL_SUSPEND=1`**，
 * 显式 false 不被环境变量覆盖（声明式配置是宿主的显式意图）。
 */
export class ApprovalSuspendPolicy {
  private constructor() {}

  /**
   * 判定审批等待超时应挂起还是拒绝。
   * @param source 携带 `approvalSuspend` 声明式值的载体（ResolvedConfig / StepRunnerDeps；
   *   字段为 `boolean | undefined`）。可缺省。
   * @returns true = 超时挂起（interrupted 收尾）；false = 超时 deny（既有行为）。
   */
  public static enabled(source?: { readonly approvalSuspend?: boolean | undefined } | undefined): boolean {
    if (source?.approvalSuspend !== undefined) return source.approvalSuspend;
    return KernelEnv.raw(ENV.approvalSuspend) === '1';
  }
}
