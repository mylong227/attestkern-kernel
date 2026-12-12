/**
 * unified diff 文件头/文件段解析（**单一实现**）。
 *
 * 为什么要有本类：`PatchApplier`（真正写盘）与 `ToolTargets`（审批/沙箱/规则展示）
 * 各自解析过一次 `+++`/`---` 头。两份手写一旦在「去前缀 / 时间戳 / `/dev/null`」上漂移，
 * 审批看到的目标就不再等于工具实际写入的目标——即「批准 A、实际写 B」。
 * 本类把解析口径收成一份，写盘侧与展示侧都只调它。
 *
 * ## 为什么按 hunk 计数解析（2026-12-12 CR4）
 *
 * 旧实现按**行前缀**扫全文：任何以 `+++ ` 开头的行都被当成新文件头。而 diff 格式本身
 * 就有歧义——新增行 `++ foo` 在补丁里写作 `+++ foo`，与文件头逐字相同。只要 hunk 里
 * 出现这种内容行，旧实现就会凭空多出一个「目标文件」：写盘侧静默写错目标，审批侧看到
 * 不存在的路径。现在按 `@@ -a,b +c,d @@` 声明的行数消费 hunk（状态机），`+++`/`---`
 * 只在**合法位置**（hunk 之外、且成对出现）才被当作文件头识别。
 *
 * 只做**纯字符串**处理（不碰文件系统），因此可以被 core / adapters 同时依赖而不破坏分层。
 */

import type { UnifiedDiffHunk } from "./unifiedDiffTargets/unifiedDiffHunk.ts";
import type { UnifiedDiffFile } from "./unifiedDiffTargets/unifiedDiffFile.ts";
import type { HunkHeader } from "./unifiedDiffTargets/hunkHeader.ts";
export type { UnifiedDiffHunk } from "./unifiedDiffTargets/unifiedDiffHunk.ts";
export type { UnifiedDiffFile } from "./unifiedDiffTargets/unifiedDiffFile.ts";

export class UnifiedDiffTargets {
  /**
   * C 引号里的单字符转义表（git 只会产出这几个；其它形态按原字符 UTF-8 字节处理）。
   */
  private static readonly C_ESCAPES: Readonly<Record<string, number>> = {
    a: 0x07,
    b: 0x08,
    f: 0x0c,
    n: 0x0a,
    r: 0x0d,
    t: 0x09,
    v: 0x0b,
    '\\': 0x5c,
    '"': 0x22,
  };

  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /**
   * 提取一段补丁的**新增侧**目标（每个文件段一条，保持出现顺序、不做去重）。
   *
   * 不去重是刻意的：调用方要用「条目数」判断补丁是单文件还是多文件
   * （`apply_patch` 的 `path` 仅在单文件时覆盖头目标），去重会让「同一文件写两段」
   * 被误判成单文件。
   *
   * @param patch 补丁文本。
   * @returns 目标路径列表；`+++ /dev/null`（删除文件）为空串。
   */
  public static addedOf(patch: string): string[] {
    return UnifiedDiffTargets.filesOf(patch).map((file) => file.targetFile);
  }

  /**
   * 提取一段补丁的**旧侧**目标（每个文件段的 `--- ` 头一条）。
   *
   * 仅用于「新增侧全为 `/dev/null`」时的展示兜底（删除补丁的真实目标是旧侧）。
   *
   * @param patch 补丁文本。
   * @returns 目标路径列表；`--- /dev/null` 为空串。
   */
  public static removedOf(patch: string): string[] {
    return UnifiedDiffTargets.filesOf(patch).map((file) => file.oldFile);
  }

  /**
   * 从单行文件头解析目标路径（`PatchApplier` 与本类共用同一口径）。
   *
   * 规则：去 4 字符前缀 → git C 引号解码（`"b/\344\270\255\346\226\207.ts"`）→
   * 取 `\t` 之前的部分（git 时间戳）→ 去首尾空白 → 剥一层 `a/` / `b/` 前缀 →
   * `/dev/null` 归一为空串。
   *
   * @param line 以 `+++ ` / `--- ` 开头的整行。
   * @returns 目标相对路径；删除文件头返回空串。
   */
  public static pathOfHeader(line: string): string {
    const raw = line.slice(4);
    const value = raw.startsWith('"') ? UnifiedDiffTargets.cUnquote(raw) : (raw.split('\t')[0] ?? '');
    const path = value.trim().replace(/^[ab]\//u, '');
    return path === '/dev/null' ? '' : path;
  }

  /**
   * 解析补丁的**全部文件段**（状态机：hunk 内的内容行永远不被当成文件头）。
   *
   * @param patch 补丁文本。
   * @returns 文件段列表（保持补丁内顺序；无任何 `+++` 头时为空数组）。
   */
  public static filesOf(patch: string): UnifiedDiffFile[] {
    const files: UnifiedDiffFile[] = [];
    const lines = patch.split('\n');
    let current: { targetFile: string; oldFile: string; hunks: UnifiedDiffHunk[] } | undefined;
    let hunk: UnifiedDiffHunk | undefined;
    let oldRemaining = 0;
    let newRemaining = 0;
    let pendingOld = '';
    for (let index = 0; index < lines.length; index += 1) {
      // CRLF 补丁按 '\n' 切开后行尾留着 '\r'，先归一，否则目标路径/hunk 行会带 '\r'。
      const line = (lines[index] ?? '').replace(/\r$/u, '');
      // 末尾空串只是补丁文本的终止换行（git diff / 模型输出的默认形态），不是上下文行。
      if (index === lines.length - 1 && line === '') {
        break;
      }
      if (hunk !== undefined && (oldRemaining > 0 || newRemaining > 0)) {
        const op = line.charAt(0);
        if (line === '' || op === ' ') {
          // 空行按「空上下文行」容忍：模型手写/传输层剥掉行尾空格后就是空串。
          hunk.lines.push(line === '' ? ' ' : line);
          oldRemaining -= 1;
          newRemaining -= 1;
          continue;
        }
        if (op === '-') {
          hunk.lines.push(line);
          oldRemaining -= 1;
          continue;
        }
        if (op === '+') {
          // 内容行 `++ x` 在补丁里正是 `+++ x`：计数未用尽时它只能是新增行，不是文件头。
          hunk.lines.push(line);
          newRemaining -= 1;
          continue;
        }
        if (op === '\\') {
          // `\ No newline at end of file`：不消耗任何计数。
          hunk.lines.push(line);
          continue;
        }
        // 其它行说明 hunk 声明的行数已不可信：视为 hunk 结束，交给下面的结构性判定重新处理。
        hunk = undefined;
      }
      if (line.startsWith('+++ ')) {
        current = {
          targetFile: UnifiedDiffTargets.pathOfHeader(line),
          oldFile: pendingOld,
          hunks: [],
        };
        files.push(current);
        pendingOld = '';
        hunk = undefined;
        continue;
      }
      if (line.startsWith('--- ')) {
        // 旧文件头：只登记，等配对的 `+++` 到来才开新段（单独一条 `---` 不是可应用的目标）。
        pendingOld = UnifiedDiffTargets.pathOfHeader(line);
        current = undefined;
        hunk = undefined;
        continue;
      }
      if (line.startsWith('@@')) {
        const header = UnifiedDiffTargets.hunkHeaderOf(line);
        if (header === undefined || current === undefined) {
          continue;
        }
        hunk = { oldStart: header.oldStart, oldCount: header.oldCount, lines: [] };
        current.hunks.push(hunk);
        oldRemaining = header.oldCount;
        newRemaining = header.newCount;
        continue;
      }
      // `diff --git` / `index …` / `new file mode` 等元数据行：不入 hunk、不改状态。
    }
    return files;
  }

  /**
   * 解析 hunk 头：`@@ -oldStart[,oldCount] +newStart[,newCount] @@`。
   * @param line 头行。
   * @returns 旧侧起始/行数与新增侧行数；格式非法为 undefined。
   */
  private static hunkHeaderOf(line: string): HunkHeader | undefined {
    const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u.exec(line);
    if (match === null) {
      return undefined;
    }
    return {
      oldStart: Number(match[1]),
      oldCount: Number(match[2] ?? 1),
      newCount: Number(match[4] ?? 1),
    };
  }

  /**
   * 解码 git 的 C 引号路径（`"b/\344\270\255..."`）。
   *
   * git 在路径含非 ASCII / 制表 / 引号时会把整条路径写成 C 风格字符串，八进制转义是
   * **字节**（UTF-8 序列），因此必须按字节累积再整体按 UTF-8 解码——直接当字符解会把
   * 中文路径解成乱码，新文件补丁就落到非法路径上。
   *
   * @param raw 以 `"` 开头的头行剩余部分。
   * @returns 解码后的路径；未闭合时按已解析部分尽力返回。
   */
  private static cUnquote(raw: string): string {
    const bytes: number[] = [];
    for (let index = 1; index < raw.length; index += 1) {
      const ch = raw.charAt(index);
      if (ch === '"') {
        break;
      }
      if (ch !== '\\') {
        for (const byte of Buffer.from(ch, 'utf8')) {
          bytes.push(byte);
        }
        continue;
      }
      const next = raw.charAt(index + 1);
      const octal = /^[0-7]{1,3}/u.exec(raw.slice(index + 1));
      if (next >= '0' && next <= '7' && octal !== null) {
        bytes.push(Number.parseInt(octal[0], 8) & 0xff);
        index += octal[0].length;
        continue;
      }
      bytes.push(UnifiedDiffTargets.escapedByteOf(next));
      index += 1;
    }
    return Buffer.from(bytes).toString('utf8');
  }

  /**
   * C 引号里单字符转义 → 字节值（未知转义按原字符的 UTF-8 字节）。
   * @param ch 反斜杠后的字符。
   * @returns 字节值。
   */
  private static escapedByteOf(ch: string): number {
    const mapped = UnifiedDiffTargets.C_ESCAPES[ch];
    if (mapped !== undefined) {
      return mapped;
    }
    const encoded = Buffer.from(ch, 'utf8');
    return encoded.length > 0 ? (encoded[0] as number) : 0x5c;
  }
}
