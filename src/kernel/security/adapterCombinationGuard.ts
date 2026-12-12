import type { ApprovalPort } from '../../contracts/ports/runtime/approval/approvalPort.ts';
import type { SandboxPort } from '../../contracts/ports/runtime/sandbox/sandboxPort.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/**
 * 装配期裁决「放权审批 × 非隔离沙箱」：该组合下 shell/写文件类工具的实质门禁同时消失，
 * 未显式传 `riskAcknowledgement: ACK_UNSAFE` 即抛 CONFIG_ERROR（fail-closed）。
 * 审批端口可能被缓存/校准装饰，裁决穿透装饰链看真正的裁决者。
 */
export class AdapterCombinationGuard {
  /** 逃生门口令（固定字符串而非布尔，防「顺手 true」）。 */
  public static readonly ACK_UNSAFE = 'unsafe-adapter-combination' as const;
  /** 放行一切请求的审批器（name 口径；行为自述见 `ApprovalPort.permitsEverything`）。 */
  private static readonly PERMISSIVE_APPROVALS: ReadonlySet<string> = new Set(['auto']);
  /** 无 OS 级隔离的沙箱（name 口径）。 */
  private static readonly NON_ISOLATING_SANDBOXES: ReadonlySet<string> = new Set([
    'passthrough',
    'policy',
  ]);
  /** 装饰链穿透上限（正常装配 ≤2 层，此处只防御异常环）。 */
  private static readonly MAX_DECORATOR_DEPTH = 8;

  private constructor() {}

  /**
   * 危险组合未获显式承认即抛 CONFIG_ERROR。
   * @param approvals 审批端口（可能是装饰链）。
   * @param sandbox 沙箱端口。
   * @param acknowledgement 宿主的风险承认口令。
   * @param source 装配来源（错误消息定位用）。
   * @returns 无返回值（安全组合或已承认风险时静默通过）。
   */
  public static verify(
    approvals: ApprovalPort,
    sandbox: SandboxPort,
    acknowledgement: string | undefined,
    source: string,
  ): void {
    if (!AdapterCombinationGuard.isUnsafe(approvals, sandbox, source)) {
      return;
    }
    if (acknowledgement === AdapterCombinationGuard.ACK_UNSAFE) {
      return;
    }
    const permissive = AdapterCombinationGuard.permissiveNameOf(approvals, 0, source) ?? approvals.name;
    throw new AttestError(
      ErrorCode.CONFIG_ERROR,
      `安全组合拒绝（${source}）：approvals='${permissive}' 对一切请求放行` +
        `（端口名 '${approvals.name}'${permissive === approvals.name ? '' : ' 是包装层，内层放行'}），` +
        `sandbox='${String(sandbox.name)}' 不提供 OS 级隔离（passthrough 全放行 / policy 仅危险命令黑名单）——` +
        `组合后 shell/写文件类工具的实质门禁同时消失，模型可无隔离执行任意命令。` +
        `修正方式（三选一）：① 不传 approvals（缺省 DenyApproval，fail-closed）；` +
        `② 注入 OS 级沙箱（restricted / windows-native / linux-landlock / macos-seatbelt / ` +
        `linux-bwrap / wsl-bwrap / linux-unshare / container）；` +
        `③ 确为受控环境时显式传 riskAcknowledgement: '${AdapterCombinationGuard.ACK_UNSAFE}' 承认风险`,
    );
  }

  /**
   * 沙箱非隔离且审批链上有放权端口。
   * @param approvals 审批端口（可能是装饰链）。
   * @param sandbox 沙箱端口。
   * @param source 装配来源（错误消息定位用）。
   * @returns 危险组合时为 true。
   */
  private static isUnsafe(approvals: ApprovalPort, sandbox: SandboxPort, source: string): boolean {
    return (
      AdapterCombinationGuard.NON_ISOLATING_SANDBOXES.has(sandbox.name) &&
      AdapterCombinationGuard.permissiveNameOf(approvals, 0, source) !== undefined
    );
  }

  /**
   * 在审批装饰链上找放权端口（缓存/校准装饰会把 name 变成 cached / `<inner>+conformal`）。
   * 穿透超过上限时 fail-closed 拒绝装配——无法判定内层即视为不安全。
   * @param approvals 审批端口。
   * @param depth 已穿透层数。
   * @param source 装配来源（错误消息定位用）。
   * @returns 放权端口名；链上无放权端口时为 undefined。
   * @throws 装饰链超过 `MAX_DECORATOR_DEPTH` 层时。
   */
  private static permissiveNameOf(
    approvals: ApprovalPort,
    depth = 0,
    source = 'AdapterCombinationGuard',
  ): string | undefined {
    // 2026-12-12 CR：先看行为自述，再看名字——`RuleApproval(defaultDecision:'allow')`
    // 行为等价 `AutoApproval`，只按名字判会静默放行「放权审批 × 非隔离沙箱」。
    if (approvals.permitsEverything === true) {
      return approvals.name;
    }
    if (AdapterCombinationGuard.PERMISSIVE_APPROVALS.has(approvals.name)) {
      return approvals.name;
    }
    if (depth >= AdapterCombinationGuard.MAX_DECORATOR_DEPTH) {
      throw new AttestError(
        ErrorCode.CONFIG_ERROR,
        `审批端口装饰链超过 ${String(AdapterCombinationGuard.MAX_DECORATOR_DEPTH)} 层（${source}）：` +
          `无法判定内层是否为放权审批，按 fail-closed 拒绝装配——请减少审批包装层数（缓存/校准最多两层）`,
      );
    }
    const inner = AdapterCombinationGuard.innerOf(approvals);
    return inner === undefined
      ? undefined
      : AdapterCombinationGuard.permissiveNameOf(inner, depth + 1, source);
  }

  /**
   * 取装饰器内层端口（只认显式暴露 `delegate` 的装饰器）。
   * @param approvals 审批端口。
   * @returns 内层端口；非装饰器时为 undefined。
   */
  private static innerOf(approvals: ApprovalPort): ApprovalPort | undefined {
    const candidate = (approvals as { readonly delegate?: unknown }).delegate;
    if (candidate === undefined || candidate === approvals) return undefined;
    const shape = candidate as { readonly name?: unknown; readonly decide?: unknown };
    if (typeof shape.name !== 'string' || typeof shape.decide !== 'function') return undefined;
    return candidate as ApprovalPort;
  }
}
