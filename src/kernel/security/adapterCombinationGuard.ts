import type { ApprovalPort } from '../../contracts/ports/runtime/approval/approvalPort.ts';
import type { SandboxPort } from '../../contracts/ports/runtime/sandbox/sandboxPort.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

import type { ApprovalChainInspection } from "./adapterCombinationGuard/approvalChainInspection.ts";

/**
 * 装配期裁决「放权审批 × 非隔离沙箱」：该组合下 shell/写文件类工具的实质门禁同时消失，
 * 未显式传 `riskAcknowledgement: ACK_UNSAFE` 即抛 CONFIG_ERROR（fail-closed）。
 * 审批端口可能被缓存/校准装饰，裁决穿透装饰链看真正的裁决者。
 *
 * 2026-12-12 CR（R4/p01-1）：**未知 ⇒ 保守**。此前只认「自述 `permitsEverything`」或端口名
 * `'auto'`，于是宿主/插件注入一个行为与 `AutoApproval` 逐字等价、名字叫 `web-ui` /
 * `trusted-mode` / `always-allow` 的端口时，守卫静默通过——安全闸的判定权交给了被审对象
 * 自己的自述。现在：装饰链走到叶子（无 `delegate`）后，若叶子既不在**仓内已知收敛集合**里、
 * 又没显式声明 `permitsEverything`，就按「视为放权」处理并抛 CONFIG_ERROR 要求显式声明
 * （与同方法内「装饰链过深 ⇒ 无法判定即不安全」同一口径）。
 */
export class AdapterCombinationGuard {
  /** 逃生门口令（固定字符串而非布尔，防「顺手 true」）。 */
  public static readonly ACK_UNSAFE = 'unsafe-adapter-combination' as const;
  /** 放行一切请求的审批器（name 口径；行为自述见 `ApprovalPort.permitsEverything`）。 */
  private static readonly PERMISSIVE_APPROVALS: ReadonlySet<string> = new Set(['auto']);
  /**
   * 仓内已知审批叶子（`src/kernel/adapters/approval/**` 的六个实现）。
   *
   * 它们都显式声明了 `permitsEverything`（auto=true，其余=false）；本集合是**兼容兜底**：
   * 旧编译产物/第三方移植的名字若与仓内叶子同名，按「已知非放权」处理，不因缺少自述位
   * 而在安全组合上误报。新端口必须显式声明，不能靠改名混进这张表。
   */
  private static readonly KNOWN_LEAF_APPROVALS: ReadonlySet<string> = new Set([
    'auto',
    'deny',
    'ask',
    'rules',
    'plan',
    'guardian',
  ]);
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
    // 沙箱隔离充分时不看审批链：放权审批在 OS 级隔离下不是「门禁同时消失」。
    if (!AdapterCombinationGuard.NON_ISOLATING_SANDBOXES.has(sandbox.name)) {
      return;
    }
    // 装饰链过深在**任何**组合下都无法判定内层 ⇒ 先 fail-closed（承认风险也不能跳过）。
    const inspection = AdapterCombinationGuard.inspect(approvals, 0, source);
    if (inspection.permissive === undefined && inspection.undeclared === undefined) {
      return;
    }
    if (acknowledgement === AdapterCombinationGuard.ACK_UNSAFE) {
      return;
    }
    if (inspection.undeclared !== undefined) {
      throw new AttestError(
        ErrorCode.CONFIG_ERROR,
        `安全组合拒绝（${source}）：审批端口 '${inspection.undeclared}' 既不是仓内已知叶子` +
          `（${[...AdapterCombinationGuard.KNOWN_LEAF_APPROVALS].join('/')}），` +
          `也未声明 permitsEverything——无法判定它是否对一切请求放行，按保守（视为放权）拒绝装配。` +
          `修正方式（三选一）：① 在端口上显式声明行为自述 ` +
          `permitsEverything: false（不放权）或 true（放权，改注入 OS 级沙箱）；` +
          `② 若它是装饰器，暴露 delegate 让守卫穿透到真正的裁决者；` +
          `③ 确为受控环境时显式传 riskAcknowledgement: '${AdapterCombinationGuard.ACK_UNSAFE}' 承认风险`,
      );
    }
    const permissive = inspection.permissive ?? approvals.name;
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
   * 检视审批链：先看行为自述，再看名字，最后穿透装饰器；停在叶子时按「未知 ⇒ 保守」判定。
   * 穿透超过上限时 fail-closed 拒绝装配——无法判定内层即视为不安全。
   * @param approvals 审批端口。
   * @param depth 已穿透层数。
   * @param source 装配来源（错误消息定位用）。
   * @returns 放权命中 / 未自述叶子（两者至多一个）。
   * @throws 装饰链超过 `MAX_DECORATOR_DEPTH` 层时。
   */
  private static inspect(
    approvals: ApprovalPort,
    depth: number,
    source: string,
  ): ApprovalChainInspection {
    // 2026-12-12 CR：先看行为自述，再看名字——`RuleApproval(defaultDecision:'allow')`
    // 行为等价 `AutoApproval`，只按名字判会静默放行「放权审批 × 非隔离沙箱」。
    if (approvals.permitsEverything === true) {
      return { permissive: approvals.name };
    }
    if (AdapterCombinationGuard.PERMISSIVE_APPROVALS.has(approvals.name)) {
      return { permissive: approvals.name };
    }
    if (depth >= AdapterCombinationGuard.MAX_DECORATOR_DEPTH) {
      throw new AttestError(
        ErrorCode.CONFIG_ERROR,
        `审批端口装饰链超过 ${String(AdapterCombinationGuard.MAX_DECORATOR_DEPTH)} 层（${source}）：` +
          `无法判定内层是否为放权审批，按 fail-closed 拒绝装配——请减少审批包装层数（缓存/校准最多两层）`,
      );
    }
    const inner = AdapterCombinationGuard.innerOf(approvals);
    if (inner !== undefined) {
      return AdapterCombinationGuard.inspect(inner, depth + 1, source);
    }
    // 叶子：显式自述不放权 / 仓内已知叶子都算可判定；其余按保守（视为放权）标记。
    if (
      approvals.permitsEverything === false ||
      AdapterCombinationGuard.KNOWN_LEAF_APPROVALS.has(approvals.name)
    ) {
      return {};
    }
    return { undeclared: approvals.name };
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
