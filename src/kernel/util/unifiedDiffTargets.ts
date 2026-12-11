/**
 * unified diff 文件头目标解析（**单一实现**）。
 *
 * 为什么要有本类：`PatchApplier`（真正写盘）与 `ToolTargets`（审批/沙箱/规则展示）
 * 各自解析过一次 `+++`/`---` 头。两份手写一旦在「去前缀 / 时间戳 / `/dev/null`」上漂移，
 * 审批看到的目标就不再等于工具实际写入的目标——即「批准 A、实际写 B」。
 * 本类把解析口径收成一份，写盘侧与展示侧都只调它。
 *
 * 只做**纯字符串**处理（不碰文件系统），因此可以被 core / adapters 同时依赖而不破坏分层。
 */
export class UnifiedDiffTargets {
  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /**
   * 提取一段补丁的**新增侧**目标（每个 `+++` 行一条，保持出现顺序、不做去重）。
   *
   * 不去重是刻意的：调用方要用「条目数」判断补丁是单文件还是多文件
   * （`apply_patch` 的 `path` 仅在单文件时覆盖头目标），去重会让「同一文件写两段」
   * 被误判成单文件。
   *
   * @param patch 补丁文本。
   * @returns 目标路径列表；`+++ /dev/null`（删除文件）为空串。
   */
  public static addedOf(patch: string): string[] {
    return UnifiedDiffTargets.headersOf(patch, '+++ ');
  }

  /**
   * 提取一段补丁的**旧侧**目标（每个 `---` 行一条）。
   *
   * 仅用于「新增侧全为 `/dev/null`」时的展示兜底（删除补丁的真实目标是旧侧）。
   *
   * @param patch 补丁文本。
   * @returns 目标路径列表；`--- /dev/null` 为空串。
   */
  public static removedOf(patch: string): string[] {
    return UnifiedDiffTargets.headersOf(patch, '--- ');
  }

  /**
   * 从单行文件头解析目标路径（`PatchApplier` 与本类共用同一口径）。
   *
   * 规则：去掉 4 字符前缀 → 取 `\t` 之前的部分（git 时间戳）→ 去首尾空白 →
   * 剥掉一层 `a/` / `b/` 前缀 → `/dev/null` 归一为空串。
   *
   * @param line 以 `+++ ` / `--- ` 开头的整行。
   * @returns 目标相对路径；删除文件头返回空串。
   */
  public static pathOfHeader(line: string): string {
    const raw = line.slice(4).split('\t')[0] ?? '';
    const path = raw.trim().replace(/^[ab]\//u, '');
    return path === '/dev/null' ? '' : path;
  }

  /**
   * 按前缀扫描全部文件头行。
   *
   * @param patch 补丁文本。
   * @param prefix 行前缀（`+++ ` 或 `--- `）。
   * @returns 目标路径列表（可能含空串，交由调用方过滤）。
   */
  private static headersOf(patch: string, prefix: string): string[] {
    const out: string[] = [];
    for (const line of patch.split('\n')) {
      // CRLF 补丁按 '\n' 切开后行尾留着 '\r'，先归一，否则目标路径会带 '\r'。
      const normalized = line.replace(/\r$/u, '');
      if (normalized.startsWith(prefix)) {
        out.push(UnifiedDiffTargets.pathOfHeader(normalized));
      }
    }
    return out;
  }
}
