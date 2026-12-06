/**
 * 宿主命令行的安全构造器（2026-11-08 审计 P0：容器/WSL 包装命令经 `cmd.exe` 二次解析逃逸）。
 *
 * 为什么需要：本仓的沙箱后端产出的是**一条命令文本**，最终由 shell 工具交给
 * `cmd.exe /d /s /c "<命令>"`（Windows）或 `/bin/sh -c`（POSIX）执行。Windows 上 `cmd.exe`
 * 的引号规则与 `CommandLineToArgvW` **不同**：反斜杠不能转义引号，每个 `"` 都翻转一次引号状态。
 * 因此把模型命令按 argv 规则转义后拼进 `cmd.exe` 命令行时，只要命令本身含奇数个引号，
 * 紧随其后的 `&` / `|` 就落在引号外，被 **宿主** cmd 当命令分隔符执行——容器/WSL 隔离被绕过。
 *
 * 结论：模型命令不得以原文出现在宿主命令行上。Windows 宿主一律改用
 * {@link posixScriptInvocation}：命令原文 base64 编码后经 `base64 -d | sh` 在容器/WSL 内还原。
 * base64 字符集（`A-Za-z0-9+/=`）不含任何 cmd 元字符，宿主侧只剩一对成对引号，
 * 引号奇偶性不再受命令内容影响。base64 缺失时命令在隔离域内失败（fail-closed），
 * **不会**有任何字节回到宿主 shell。
 */
export class HostCommandBuilder {
  /* v8 ignore next 2 */
  // 纯静态类：私有构造器，实例化路径刻意不可达。
  private constructor() {}

  /**
   * 把一段 POSIX 脚本变成「安全传输 + 在目标 shell 内还原执行」的片段。
   *
   * 结果形如 `echo <base64>|base64 -d|sh`：调用方负责把它作为**单个参数**交给目标 shell
   * （容器内 `sh -lc`、WSL 内 `/bin/sh -c`）；该片段本身不含引号、反斜杠、`%`、`&` 等宿主元字符。
   * @param script 原始命令文本（任意内容，含引号/换行/`&`/`%` 均可）。
   * @returns 单参数安全片段；调用方需按宿主规则整体加引号（Windows 用双引号）。
   */
  public static posixScriptInvocation(script: string): string {
    const encoded = Buffer.from(script, 'utf8').toString('base64');
    return `echo ${encoded}|base64 -d|sh`;
  }

  /**
   * Windows argv 引号（`CommandLineToArgvW` 规则）：双引号包裹，内部 `"` 前加奇数个反斜杠，
   * 结尾反斜杠加倍——否则带尾反斜杠的路径会吃掉收尾引号。
   *
   * ⚠️ 只适用于**交给目标程序自身解析**的参数（如 `docker` / `wsl.exe` 的 argv）：
   * 参数值里不得再夹带模型命令原文（那必须走 {@link posixScriptInvocation}）。
   * @param value 参数原文。
   * @returns 双引号包裹并转义后的片段。
   */
  public static quoteWindowsArg(value: string): string {
    let out = '"';
    let backslashes = 0;
    for (const char of value) {
      if (char === '\\') {
        backslashes += 1;
        continue;
      }
      if (char === '"') {
        out += `${'\\'.repeat(backslashes * 2 + 1)}"`;
        backslashes = 0;
        continue;
      }
      out += `${'\\'.repeat(backslashes)}${char}`;
      backslashes = 0;
    }
    out += `${'\\'.repeat(backslashes * 2)}"`;
    return out;
  }

  /**
   * Windows 路径参数引号：不含空格/元字符时原样输出，否则按 argv 规则加引号。
   *
   * 用于 `--bind <path> <path>` 这类由目标程序解析的路径；路径含空格时不加引号会被
   * `cmd.exe` 拆成两个参数（bwrap 于是绑定错目录）。
   * @param value 路径原文。
   * @returns 可直接拼进宿主命令行的片段。
   */
  public static quoteWindowsPath(value: string): string {
    return /^[A-Za-z0-9_@+=:,./\\-]+$/u.test(value)
      ? value
      : HostCommandBuilder.quoteWindowsArg(value);
  }
}
