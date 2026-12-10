import type { ApprovalPort } from '../../contracts/ports/runtime/approval.ts';
import type { SandboxPort } from '../../contracts/ports/runtime/sandbox/sandboxPort.ts';
import { ErrorCode, OmniError } from '../../contracts/errors/omniError.ts';

/**
 * 安全组合裁决（S1，2026-12-10 审计）：适配器两两看都合法、组合起来即「模型可无隔离执行
 * 任意命令」——本类把这条语义冲突收成**组合根的单点裁决**（先例：ServerAuthGuard 是 HTTP
 * 暴露面的唯一裁决点，本类是工具面组合的对应物）。
 *
 * ## 裁决规则
 *
 * `AutoApproval`（对一切审批请求放行）与**非隔离沙箱**（`passthrough` 直通放行一切动作；
 * `policy` 只按危险命令黑名单拦截、未列举的命令放行）组合时，shell/写文件类工具的最后一道
 * 实质门禁同时消失——缺省承诺「fail-closed」在该组合下失守。构造期直接拒绝（`ConfigError`），
 * 绝不静默起跑；宿主确实要这个组合（如受控演示环境）时，必须显式传
 * `riskAcknowledgement: 'unsafe-adapter-combination'` 承认风险，并落一条启动期审计日志。
 *
 * ## 为什么在装配点而不是 ToolGate
 *
 * ToolGate 是**逐次调用**的门禁，看不到「端口组合」这个装配期事实；而组合一旦成形，后续每次
 * 调用都带同一缺口——在装配点一次拦截，比在每次调用上重复判定更早、更便宜、且不可绕过
 * （宿主不可能在两端口间偷换组合而不重建内核）。
 */
export class AdapterCombinationGuard {
  /** 逃生门取值（显式承认风险的唯一口令；不设布尔，防止「顺手 true」）。 */
  public static readonly ACK_UNSAFE = 'unsafe-adapter-combination' as const;
  /** 无隔离审批器名单（name 口径；`deny` 缺省安全，不列）。 */
  private static readonly PERMISSIVE_APPROVALS: ReadonlySet<string> = new Set(['auto']);
  /** 无 OS 隔离/仅黑名单的沙箱名单（name 口径）。 */
  private static readonly NON_ISOLATING_SANDBOXES: ReadonlySet<string> = new Set([
    'passthrough',
    'policy',
  ]);

  // 纯静态类：私有构造器，实例化路径不可达。
  private constructor() {}

  /**
   * 裁决「审批 × 沙箱」组合；危险组合未获显式承认即抛 `ConfigError`。
   * @param approvals 审批端口。
   * @param sandbox 沙箱端口。
   * @param acknowledgement 宿主的风险承认口令（`OmniKernelInput.riskAcknowledgement`）。
   * @param source 装配来源描述（错误消息与审计日志定位用）。
   */
  public static verify(
    approvals: ApprovalPort,
    sandbox: SandboxPort,
    acknowledgement: string | undefined,
    source: string,
  ): void {
    if (!AdapterCombinationGuard.isUnsafe(approvals, sandbox)) {
      return;
    }
    if (acknowledgement === AdapterCombinationGuard.ACK_UNSAFE) {
      return;
    }
    throw new OmniError(
      ErrorCode.CONFIG_ERROR,
      `安全组合拒绝（${source}）：approvals='${String(approvals.name)}' 对一切请求放行，` +
        `sandbox='${String(sandbox.name)}' 不提供 OS 级隔离（passthrough 全放行 / policy 仅危险命令黑名单）——` +
        `组合后 shell/写文件类工具的实质门禁同时消失，模型可无隔离执行任意命令。` +
        `修正方式（三选一）：① 不传 approvals（缺省 DenyApproval，fail-closed）；` +
        `② 注入 OS 级沙箱（restricted / windows-native / landlock / seatbelt / bwrap / unshare / container）；` +
        `③ 确为受控环境时显式传 riskAcknowledgement: '${AdapterCombinationGuard.ACK_UNSAFE}' 承认风险`,
    );
  }

  /**
   * 组合是否危险（放权审批 × 非隔离沙箱）。
   * @param approvals 审批端口。
   * @param sandbox 沙箱端口。
   * @returns 危险组合时为 true。
   */
  private static isUnsafe(approvals: ApprovalPort, sandbox: SandboxPort): boolean {
    return (
      AdapterCombinationGuard.PERMISSIVE_APPROVALS.has(approvals.name) &&
      AdapterCombinationGuard.NON_ISOLATING_SANDBOXES.has(sandbox.name)
    );
  }
}
