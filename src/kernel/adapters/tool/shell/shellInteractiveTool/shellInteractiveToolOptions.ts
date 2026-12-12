import type { EgressProxyEndpoint } from '../../../../../contracts/ports/runtime/sandbox/egressProxyEndpoint.ts';
import type { ToolContext } from '../../../../../contracts/ports/tool/tool/toolContext.ts';
import type { PtyProbe } from "../ptyCapability.ts";
import { ShellCommandPolicy } from "../shellCommandPolicy.ts";
import { ShellInteractiveExecutor } from "../shellInteractiveExecutor.ts";

/** `shell_interactive` 工具选项。 */
export interface ShellInteractiveToolOptions {
  /** 单条命令默认超时（毫秒），默认 600_000（10 分钟）。 */
  readonly timeoutMs?: number;
  /** 单条命令超时上限（毫秒），默认 3_600_000（1 小时）；调用方按次申请值会被钳制到 `[MIN, max]`。 */
  readonly maxTimeoutMs?: number;
  /** 命令文本长度上限（字符），默认 8192。 */
  readonly maxCommandLength?: number;
  /** 命令裁决器（纵深防御，可选）：返回错误说明即拒绝执行。 */
  readonly guard?: (command: string, context: ToolContext) => string | undefined;
  /** 工具层命令策略（默认 audit：解析并记录、不阻断）。 */
  readonly policy?: ShellCommandPolicy;
  /** PTY 探测输入（可选；测试注入以脱离真终端）。 */
  readonly probe?: PtyProbe | undefined;
  /** 执行器（缺省真 spawn + `stdio: 'inherit'`；测试可注入假实现）。 */
  readonly executor?: Pick<ShellInteractiveExecutor, 'run'>;
  /**
   * OS 沙箱命令包装（可选）：与 {@link ShellTool} 同一注入面。
   *
   * 为什么必须有（2026-11-08 收口）：交互式这条支路原先**只有策略裁决、没有命令包装**——
   * 选了 bwrap/seatbelt 的用户用 `shell_interactive` 执行命令时，命令仍在宿主上裸跑。
   * 包装在策略与裁决之后应用（先按原始命令裁决，再把裁决通过的文本包进沙箱）。
   */
  readonly commandWrapper?: ((command: string, cwd: string) => string) | undefined;
  /** 命令结束释放 wrapper 临时工件（可选；与 {@link commandWrapper} 成对注入）。 */
  readonly commandWrapperRelease?: ((wrapped: string) => void) | undefined;
  /**
   * R2 出口代理端口（可选）：与 {@link ShellTool} 的 `egressProxyPort` 同一注入面——
   * >0 时子进程环境注入 `HTTPS_PROXY/HTTP_PROXY` 并清空 `NO_PROXY`。缺省/0 = 行为不变。
   */
  readonly egressProxyPort?: number | (() => number | EgressProxyEndpoint) | undefined;
}
