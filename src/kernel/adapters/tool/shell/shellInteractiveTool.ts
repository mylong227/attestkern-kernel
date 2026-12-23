import type { EgressProxyEndpoint } from '../../../../contracts/ports/runtime/sandbox/egressProxyEndpoint.ts';
/**
 * `shell_interactive` 工具：在**真终端**里以前台直通方式跑交互式命令。
 *
 * ## 与 `shell` 工具的区别（别混用）
 *
 * | | `shell` | `shell_interactive` |
 * |---|---|---|
 * | stdio | 管道，输出捕获后回灌模型 | `inherit`，输出直接写在用户终端上 |
 * | 适用 | 构建/测试/grep 等非交互命令 | vim / htop / ssh / 交互式安装器等 TUI |
 * | 超时 | 默认 30s，可申请到 10 分钟 | 默认 10 分钟（交互式天然更久），可申请到 1 小时 |
 * | 无 TTY 时 | 照常走管道执行 | **fail-closed**（不静默退化成管道） |
 *
 * ## 为什么无 TTY 必须 fail-closed
 *
 * 一条交互式命令被接到管道上，最坏情况是「卡住等输入」把整轮 agent 挂死，最好情况也是
 * 行为与用户预期完全不同。故本工具在**无 TTY 且无 `script`** 时直接返回失败，并给出可执行原因
 * （去真终端里启动、或改用 `shell` 工具），而不是假装成功。
 *
 * 能力分级由 {@link PtyCapability} 单点负责，本类只做「校验 → 裁决 → 分级 → 执行 → 如实回传」。
 */
import type { ToolCall } from '../../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolResult } from '../../../../contracts/ports/tool/tool/toolResult.ts';
import { TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import { ErrorMessage } from '../../../../foundation/errorMessage.ts';
import { log } from '../../../util/api/logging.ts';
import { ToolTexts } from '../../../util/api/toolMessages.ts';
import { WorkspaceFileCoordinator } from '../fs/workspaceFileCoordinator.ts';
import type { PtyProbe, PtyReport } from './ptyCapability.ts';
import { ptyCapability } from './ptyCapability.ts';
import { ShellChildEnv } from './shellChildEnv.ts';
import { ShellCommandPolicy } from './shellCommandPolicy.ts';
import type { InteractiveRunOutcome } from './shellInteractiveExecutor.ts';
import { ShellInteractiveExecutor } from './shellInteractiveExecutor.ts';
import type { ShellInteractiveToolOptions } from "./shellInteractiveTool/shellInteractiveToolOptions.ts";
import {
SHELL_INTERACTIVE_DEFAULT_TIMEOUT_MS,
SHELL_INTERACTIVE_MAX_TIMEOUT_MS,
SHELL_MIN_TIMEOUT_MS,
} from './shellTimeouts.ts';
export type { ShellInteractiveToolOptions } from "./shellInteractiveTool/shellInteractiveToolOptions.ts";

/**
 * 交互式 shell 工具：TTY 环境下以 `stdio: 'inherit'` 直通真终端。
 */
export class ShellInteractiveTool {
  /** 单次调用允许的最小超时（毫秒；与前台 shell 同族共用一口径）。 */
  public static readonly MIN_TIMEOUT_MS = SHELL_MIN_TIMEOUT_MS;

  /** 交互式默认超时（毫秒）：交互式会话天然比批处理久，故默认给 10 分钟。 */
  public static readonly DEFAULT_TIMEOUT_MS = SHELL_INTERACTIVE_DEFAULT_TIMEOUT_MS;

  /** 单次调用允许的最大超时（毫秒）：1 小时。 */
  public static readonly MAX_TIMEOUT_MS = SHELL_INTERACTIVE_MAX_TIMEOUT_MS;

  /** 工具层命令策略。 */
  private readonly policy: ShellCommandPolicy;
  /** 单条命令默认超时（毫秒）。 */
  private readonly timeoutMs: number;
  /** 单条命令超时上限（毫秒）。 */
  private readonly maxTimeoutMs: number;
  /** 命令文本长度上限（字符）。 */
  private readonly maxCommandLength: number;
  /** 可选命令裁决器。 */
  private readonly guard: ShellInteractiveToolOptions['guard'];
  /** PTY 探测输入。 */
  private readonly probe: PtyProbe | undefined;
  /** 交互式执行器。 */
  private readonly executor: Pick<ShellInteractiveExecutor, 'run'>;
  /** OS 沙箱命令包装（未注入时为空，命令按原样执行）。 */
  private readonly commandWrapper: ShellInteractiveToolOptions['commandWrapper'];
  /** wrapper 临时工件的释放入口（命令结束后调用；与 wrapper 成对注入）。 */
  private readonly commandWrapperRelease: ShellInteractiveToolOptions['commandWrapperRelease'];
  /** R2 出口代理端口（<=0/缺省 = 不注入代理环境，行为不变）。 */
  private readonly egressProxyPort: number | (() => number | EgressProxyEndpoint);

  /**
   * @param options 工具选项（超时/长度上限、可选裁决器与策略、探测输入与执行器）。
   */
  public constructor(options: ShellInteractiveToolOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? ShellInteractiveTool.DEFAULT_TIMEOUT_MS;
    this.maxTimeoutMs = Math.max(
      ShellInteractiveTool.MIN_TIMEOUT_MS,
      options.maxTimeoutMs ?? ShellInteractiveTool.MAX_TIMEOUT_MS,
    );
    this.maxCommandLength = options.maxCommandLength ?? 8192;
    this.guard = options.guard;
    this.policy = options.policy ?? new ShellCommandPolicy();
    this.probe = options.probe;
    this.executor = options.executor ?? new ShellInteractiveExecutor();
    this.commandWrapper = options.commandWrapper;
    this.commandWrapperRelease = options.commandWrapperRelease;
    this.egressProxyPort = options.egressProxyPort ?? 0;
  }

  /** 工具定义。 */
  public readonly definition: ToolDefinition = {
    name: TOOL_NAMES.shellInteractive,
    description: ToolTexts.description(TOOL_NAMES.shellInteractive),
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: ToolTexts.parameter(TOOL_NAMES.shellInteractive, 'command') },
        timeout_ms: {
          type: 'number',
          description:
            ToolTexts.parameter(TOOL_NAMES.shellInteractive, 'timeout_ms'),
        },
      },
      required: ['command'],
    },
  };

  /**
   * 当前进程可用的交互式能力（供组合根 / 诊断命令如实报告「本机能不能交互」）。
   *
   * @returns PTY 分级探测结论。
   */
  public capability(): PtyReport {
    return ptyCapability.detect(this.probe ?? {});
  }

  /**
   * 执行交互式命令。
   *
   * @param call 工具调用（实参须含 command 字符串，可选 timeout_ms）。
   * @param context 工具上下文（workspaceRoot、sessionId 等）。
   * @returns 成功时 ok:true 且说明输出已直接写在终端上；命令为空/超长、被策略或裁决器拒绝、
   *   非 TTY 环境（fail-closed）、超时或非零退出时 ok:false（附可执行原因）。
   */
  public async handle(call: ToolCall, context: ToolContext): Promise<ToolResult> {
    const command = String(call.arguments['command'] ?? '').trim();
    if (command === '') {
      return this.failure(call.id, `命令为空`);
    }
    if (command.length > this.maxCommandLength) {
      return this.failure(call.id, `命令过长（${String(command.length)} > ${String(this.maxCommandLength)} 字符）`);
    }
    const denied = this.policy.decide(command);
    if (denied !== undefined) {
      return this.failure(call.id, denied);
    }
    const denial = this.guard?.(command, context);
    if (denial !== undefined) {
      return this.failure(call.id, denial);
    }

    const report = this.capability();
    const cwd = context.workspaceRoot !== '' ? context.workspaceRoot : undefined;
    if (cwd === undefined) {
      log.warn('shellInteractive.noWorkspaceRoot', {
        sessionId: context.sessionId,
        hint: `未注入 workspaceRoot，命令将继承进程工作目录`,
      });
    }
    // 顺序与 shell 工具一致：先按**原始命令**过策略/裁决，再把通过的文本包进 OS 沙箱。
    // 包装后仍走 PTY 分级（bwrap/seatbelt 的包装文本同样能交给 `script -qec` / 交互 shell）。
    const executable = this.commandWrapper?.(command, cwd ?? process.cwd()) ?? command;
    const argv = ptyCapability.argvOf(executable, report);
    if (argv === null) {
      // fail-closed：无 TTY 且无 `script` ⇒ 明确失败，绝不退化成管道执行（那会让交互式命令挂死整轮）。
      this.commandWrapperRelease?.(executable);
      return this.failure(call.id, report.reason);
    }

    const timeoutMs = this.effectiveTimeout(call.arguments['timeout_ms']);
    try {
      const outcome = await this.executor.run(argv.bin, argv.args, {
        cwd,
        env: { ...ShellChildEnv.withEgressProxy(ShellChildEnv.clean(), this.egressProxyPort), ...context.environment },
        timeoutMs,
        // 转发会话取消（2026-09-26 审计 S12）：前台 shell 早已透传 `context.signal`，
        // 交互式这条支路漏了 ⇒ 撤销回合也停不下来，命令最长跑到 1 小时上限。
        ...(context.signal !== undefined ? { signal: context.signal } : {}),
      });
      // M56 读缓存（2026-12-11）：交互式命令已经真实执行（无论退出码/超时/取消）都可能
      // 改盘，推进读缓存失效锚点——口径与 `ShellTool` 同锚点（见 `invalidateReadCache`）。
      WorkspaceFileCoordinator.invalidateReadCacheOf(context.workspaceRoot);
      return this.toResult(call.id, report, outcome, timeoutMs);
    } catch (error) {
      return this.failure(call.id, error);
    } finally {
      // 命令结束即释放沙箱临时工件（2026-12-12 CR R4/p22-5）；未接 wrapper 时 no-op。
      this.commandWrapperRelease?.(executable);
    }
  }

  /**
   * 把执行结果映射为工具结果（交互式没有输出可回灌，故只报状态）。
   *
   * @param callId 工具调用 ID。
   * @param report 本次使用的 PTY 探测结论（用于说明「在哪种终端里执行」）。
   * @param outcome 子进程执行结果。
   * @param timeoutMs 本次调用生效的超时（用于超时文案）。
   * @returns 工具结果（退出码如实回传）。
   */
  private toResult(
    callId: string,
    report: PtyReport,
    outcome: InteractiveRunOutcome,
    timeoutMs: number,
  ): ToolResult {
    const where = ShellInteractiveTool.describeMode(report);
    if (outcome.timedOut) {
      return {
        callId,
        ok: false,
        error: `交互式命令超时（${String(timeoutMs)}ms，${String(where)}），已终止子进程（输出直接写在终端上，未回灌上下文）`,
      };
    }
    if (outcome.signal !== null && outcome.exitCode === null) {
      return { callId, ok: false, error: `交互式命令被信号终止：${String(outcome.signal)}（${String(where)}）` };
    }
    if (outcome.exitCode !== 0) {
      return {
        callId,
        ok: false,
        exitCode: outcome.exitCode ?? undefined,
        error: `交互式命令退出码 ${String(outcome.exitCode ?? 'unknown')}（${String(where)}）`,
      };
    }
    return {
      callId,
      ok: true,
      output: `交互式命令执行完成，退出码 0（${String(where)}；输出直接写在用户终端上，未回灌上下文）。`,
    };
  }

  /**
   * 说明本次在哪种终端形态里执行（便于模型/用户归因）。
   *
   * @param report PTY 探测结论。
   * @returns 人话说明。
   */
  private static describeMode(report: PtyReport): string {
    return report.mode === 'pty-wrapper'
      ? `GNU script 伪终端`
      : `继承的父进程终端（stdio: inherit）`;
  }

  /**
   * 解析本次调用的生效超时：显式 `timeout_ms` 优先，钳制到 `[MIN, maxTimeoutMs]`；
   * 非法值（非数字/NaN/Infinity）一律回落默认，绝不把 NaN 透给定时器。
   *
   * @param requested 调用方请求的毫秒数（未知类型）。
   * @returns 生效超时毫秒数。
   */
  private effectiveTimeout(requested: unknown): number {
    if (typeof requested !== 'number' || !Number.isFinite(requested)) {
      return this.timeoutMs;
    }
    return Math.min(
      Math.max(Math.floor(requested), ShellInteractiveTool.MIN_TIMEOUT_MS),
      this.maxTimeoutMs,
    );
  }

  /**
   * 构造失败结果。
   *
   * @param callId 工具调用 ID。
   * @param error 失败原因（Error 或任意值）。
   * @returns ok:false 的工具结果。
   */
  private failure(callId: string, error: unknown): ToolResult {
    const detail = ErrorMessage.of(error);
    return { callId, ok: false, error: detail };
  }
}
