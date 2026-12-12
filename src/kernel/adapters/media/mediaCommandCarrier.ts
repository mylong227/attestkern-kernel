import { ShellInvocation } from '../tool/shell/shellInvocation.ts';

/**
 * 媒体子进程的**启动形态**（R5/p24-5 单一实现）。
 *
 * ## 为什么需要它
 *
 * Windows 上 scoop / chocolatey / npm 之类常把命令装成 `.cmd` / `.bat` **垫片**。此前
 * `spawn(垫片, args, { shell: false })` 在 Windows 上直接 EINVAL（Node 只在极少数路径上做
 * PATHEXT 解析），于是「ffmpeg 明明装好了」被报成「未找到 ffmpeg」，且 resolver 只取第一个
 * 存在候选、不会继续往后找。
 *
 * 处置与 `shell` 工具**同源**：`.cmd` / `.bat` 必须由 `cmd.exe` 承载（`ShellInvocation.path()`
 * 决定解释器、`ShellInvocation.args()` 决定 argv 形态、`needsVerbatimArgs` 决定是否原样传递），
 * 不再各写一套 Windows 引号规则。真实可执行文件（`.exe` / POSIX 二进制）保持直接 spawn
 * （不经 shell，参数里的正则/引号不会被二次解释）。
 */
export class MediaCommandCarrier {
  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /** 需要 cmd.exe 承载的批处理垫片扩展名。 */
  private static readonly BATCH = /\.(?:cmd|bat)$/iu;

  /**
   * 该命令是否批处理垫片（需要 cmd 承载）。
   * @param command 可执行文件路径。
   * @returns `.cmd` / `.bat` 时为 true。
   */
  public static isBatch(command: string): boolean {
    return MediaCommandCarrier.BATCH.test(command);
  }

  /**
   * 构造实际交给 `spawn` 的命令与参数。
   * @param command 解析出的可执行文件路径。
   * @param args 原参数数组（**不经 shell**）。
   * @param platform 平台名（默认 `process.platform`；显式传入便于在任意宿主上确定性单测）。
   * @returns 启动形态：命令、argv、是否需要 `windowsVerbatimArguments`。
   */
  public static carrierOf(
    command: string,
    args: readonly string[],
    platform: string = process.platform,
  ): { readonly command: string; readonly args: string[]; readonly windowsVerbatimArguments: boolean } {
    if (!MediaCommandCarrier.isBatch(command)) {
      return { command, args: [...args], windowsVerbatimArguments: false };
    }
    const shell = ShellInvocation.path(platform);
    const commandLine = [MediaCommandCarrier.quoteForCmd(command), ...args.map((arg) => MediaCommandCarrier.quoteForCmd(arg))].join(' ');
    return {
      command: shell,
      args: ShellInvocation.args(shell, commandLine, platform),
      windowsVerbatimArguments: ShellInvocation.needsVerbatimArgs(shell, platform),
    };
  }

  /**
   * 把单个参数引用成 cmd 可接受的形态（幂等：无特殊字符时原样返回，便于日志可读）。
   * @param value 参数原文。
   * @returns 引用后的文本。
   */
  private static quoteForCmd(value: string): string {
    if (value === '') return '""';
    // cmd 没有完美的转义；对普通路径/参数保持原样，仅在含空白或 cmd 元字符时加引号并转义内部引号。
    if (!/[\s"&|<>^%()]/u.test(value)) return value;
    return `"${value.replace(/"/gu, '""')}"`;
  }
}
