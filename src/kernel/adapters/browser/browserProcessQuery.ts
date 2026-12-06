/**
 * 浏览器进程查询（从 `ChromeProcess` 抽出的**可单测**部分，2026-11-10 机检收尾）。
 *
 * `ChromeProcess.browserPidsOf` 依赖 PowerShell CIM，整段无法在单测里执行；此前
 * 「进程名必须由 executable 派生」只用 grep 源码证明。本类把**过滤器构造**与
 * **输出解析**做成纯函数，判据可直接喂 JSON 断言（不再靠源码字符串）。
 */
export class BrowserProcessQuery {
  /* v8 ignore next 2 */
  // 纯静态类：私有构造器，实例化路径刻意不可达。
  private constructor() {}

  /**
   * 进程名：由实际可执行文件派生（msedge/chromium/brave 都合法），并按 WQL 转义单引号。
   * @param executable 可执行文件路径。
   * @returns 进程名（含扩展名）。
   */
  public static processNameOf(executable: string): string {
    // split 结果至少一个元素，pop() 必非空；`?? executable` 只为类型收口。
    /* v8 ignore next 1 */
    const base = executable.split(/[\\/]/u).pop() ?? executable;
    return base.replaceAll("'", "''");
  }

  /**
   * 构造 PowerShell CIM 查询脚本（`Name` 过滤器 + ProcessId/CommandLine 投影）。
   * @param executable 可执行文件路径。
   * @returns PowerShell 脚本。
   */
  public static scriptFor(executable: string): string {
    const processName = BrowserProcessQuery.processNameOf(executable);
    return (
      `Get-CimInstance Win32_Process -Filter "Name='${processName}'" | ` +
      'Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress'
    );
  }

  /**
   * 解析 CIM 输出：只保留命令行包含本会话 user-data-dir 的进程（Windows 大小写不敏感）。
   * @param raw PowerShell 输出（可能为空串 / 单对象 / 数组）。
   * @param userDataDir 本会话独占的 user-data-dir。
   * @returns 命中 pid（非法/非正 pid 丢弃）。
   */
  public static pidsFrom(raw: string, userDataDir: string): number[] {
    const text = raw.trim();
    if (text === '') return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return [];
    }
    const list = Array.isArray(parsed) ? parsed : [parsed];
    const marker = userDataDir.toLowerCase();
    return list
      .filter(
        (item): item is { ProcessId: number; CommandLine?: string } =>
          typeof item === 'object' && item !== null,
      )
      .filter((item) =>
        String(item.CommandLine ?? '')
          .toLowerCase()
          .includes(marker),
      )
      .map((item) => Number(item.ProcessId))
      .filter((pid) => Number.isInteger(pid) && pid > 0);
  }
}
