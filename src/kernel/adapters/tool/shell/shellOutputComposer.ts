/**
 * shell 输出组装（stdout 在前，stderr 以 `[stderr]` 前缀另起一行）。
 *
 * 单一真源（2026-12-12 CR R4/p19-4）：`shell` 工具与自验证执行器（`ShellTestCommandRunner`）
 * 曾各写一份拼接；后者甚至直接 `stdout + stderr` 无分隔，导致 stdout 末行（常缺换行，如 `# fail 1`）
 * 与 stderr 首行粘成一行，`^` 锚定的计数/失败行正则漏判。两处共用本类。
 */
export class ShellOutputComposer {
  // 纯静态类：私有构造器禁止实例化。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 组装已解码的两路输出。
   * @param stdout 解码后的标准输出。
   * @param stderr 解码后的标准错误。
   * @returns 组合文本；两路都空时为空串。
   */
  public static compose(stdout: string, stderr: string): string {
    const parts: string[] = [];
    if (stdout !== '') {
      parts.push(stdout);
    }
    if (stderr !== '') {
      parts.push(`[stderr] ${stderr}`);
    }
    return parts.join('\n');
  }
}
