import type { LineWindowOptions } from "./fileLineWindow/lineWindowOptions.ts";
export type { LineWindowOptions } from "./fileLineWindow/lineWindowOptions.ts";
export type { LineWindowResult } from "./fileLineWindow/lineWindowResult.ts";

import type { LineWindowResult } from "./fileLineWindow/lineWindowResult.ts";

/** 行窗口渲染器（无状态）。 */
export class FileLineWindow {
  /** 单次默认返回行数。 */
  public static readonly DEFAULT_LINES = 2000;

  /** 单次返回行数上限（防一次性把上下文撑爆）。 */
  public static readonly MAX_LINES = 5000;

  /**
   * 单次返回的**字节**预算（UTF-8，512 KiB；2026-10-03 修，审计 T1）。
   * 行数上限挡不住「单行 20 MB 的 minified bundle」——5000 行上限对一行式文件形同虚设，
   * 读一次就是数十 MB 进上下文（外溢后经 `spill_read` 回读仍会整段进模型）。
   * 超预算即停行，并显式追加截断标记（绝不静默）。
   */
  public static readonly MAX_WINDOW_BYTES = 512 * 1024;

  /**
   * 取行窗口。
   *
   * @param content 文件内容。
   * @param options 取行选项（offset / limit / numbered）。
   * @returns 渲染文本与定位元信息（越界请求返回空窗口 + `pastEnd`，不抛错）。
   */
  public static slice(content: string, options: LineWindowOptions = {}): LineWindowResult {
    const lines = FileLineWindow.linesOf(content);
    const totalLines = lines.length;
    const offset = Math.max(1, Math.floor(options.offset ?? 1));
    const limit = FileLineWindow.clampLimit(options.limit);
    const numbered = options.numbered !== false;
    // 空文件（0 行）没有「越界」可言：`offset=1` 只是「从开头读一个空窗口」。
    // 若仍以 `offset > totalLines` 判定，`read_file` 读空文件会误报「已越过文件末尾」，
    // 与「空文件应给出明确提示」的契约冲突（fileLineWindow / readFileTool 单测实测）。
    if (offset > Math.max(totalLines, 1)) {
      return { text: '', startLine: offset, endLine: offset - 1, totalLines, pastEnd: true };
    }
    const startIndex = offset - 1;
    const slice = lines.slice(startIndex, Math.min(startIndex + limit, totalLines));
    // 字节预算截断（2026-10-03 修，审计 T1）：行数上限对「单行 20MB 的 minified bundle」
    // 形同虚设。逐行累计 UTF-8 字节，超 {@link MAX_WINDOW_BYTES} 即停行并显式标记。
    const budgeted: string[] = [];
    let bytes = 0;
    for (const line of slice) {
      const lineBytes = Buffer.byteLength(line, 'utf8') + 1;
      if (bytes + lineBytes > FileLineWindow.MAX_WINDOW_BYTES) break;
      budgeted.push(line);
      bytes += lineBytes;
    }
    // 首行自身超预算：按**码点**裁剪该行（不能让单行文件绕过护栏）。
    // 恰好等于预算的行裁不掉任何内容——那不算「被裁」，不按截断表述。
    const first = slice[0];
    const partial = budgeted.length === 0 && first !== undefined
      ? FileLineWindow.clipToByteBudget(first, FileLineWindow.MAX_WINDOW_BYTES)
      : undefined;
    if (partial !== undefined) budgeted.push(partial);
    const endLine = offset - 1 + budgeted.length;
    const text = numbered ? FileLineWindow.number(budgeted, offset) : budgeted.join('\n');
    return {
      text: text + FileLineWindow.markerOf({
        offset,
        clipped: partial !== undefined && partial !== first,
        returned: budgeted.length,
        requested: slice.length,
        rest: totalLines - endLine,
      }),
      startLine: offset,
      endLine,
      totalLines,
      pastEnd: false,
    };
  }

  /**
   * 字节预算截断标记（窗口按预算读全时为空串——绝不把「读全了」或「按 limit 正常停下」说成截断）。
   *
   * 首行被裁与「整行未返回」分开表述：被裁的那一半按行分页取不回来（`offset` 只能翻到下一整行），
   * 所以只在其后确有整行未返回时才给 `offset` 提示，其余情况指给 grep / shell。
   * @param view 窗口事实：起始行 / 首行是否被裁 / 实际与请求的行数 / 其后整行未返回的行数。
   * @returns 追加在窗口文本末尾的标记。
   */
  private static markerOf(view: {
    readonly offset: number;
    readonly clipped: boolean;
    readonly returned: number;
    readonly requested: number;
    readonly rest: number;
  }): string {
    const head = `\n…[窗口因字节预算（${String(FileLineWindow.MAX_WINDOW_BYTES / 1024)} KiB）截断，`;
    if (view.clipped) {
      const next = view.rest > 0
        ? `，其后还有 ${String(view.rest)} 行未返回，可用 offset=${String(view.offset + 1)} 继续分页`
        : '';
      return `${head}第 ${String(view.offset)} 行超预算，只返回了它的开头一段（本行未完）${next}；该行剩余部分无法按行返回，请用 grep 定位或用 shell 截取]`;
    }
    if (view.returned === view.requested) return '';
    return `${head}已返回 ${String(view.returned)}/${String(view.requested)} 行；请用 offset 继续分页或用 grep 定位]`;
  }

  /**
   * 按码点把单行裁剪到字节预算内（不产生孤立代理项），并附显式截断说明。
   * @param line 超预算的行。
   * @param maxBytes 字节上限。
   * @returns 裁剪后的行（尾部带 `[本行已截断]` 标记）。
   */
  private static clipToByteBudget(line: string, maxBytes: number): string {
    let bytes = 0;
    let out = '';
    for (const cp of line) {
      const width = Buffer.byteLength(cp, 'utf8');
      if (bytes + width > maxBytes) {
        return `${String(out)}…[本行已截断]`;
      }
      bytes += width;
      out += cp;
    }
    return out;
  }

  /**
   * 拆行（空内容视为 0 行，避免 `''.split('\n')` 产出的一行空串）。
   *
   * @param content 文件内容。
   * @returns 行数组。
   */
  private static linesOf(content: string): readonly string[] {
    return content === '' ? [] : content.split('\n');
  }

  /**
   * 钳制 limit 到 `[1, MAX_LINES]`。
   *
   * @param limit 请求的行数（可为 undefined / 非整数 / 非正数）。
   * @returns 生效行数。
   */
  private static clampLimit(limit: number | undefined): number {
    if (limit === undefined || !Number.isFinite(limit)) {
      return FileLineWindow.DEFAULT_LINES;
    }
    const floored = Math.floor(limit);
    if (floored < 1) {
      return 1;
    }
    return Math.min(floored, FileLineWindow.MAX_LINES);
  }

  /**
   * 渲染行号前缀（宽度按窗口内最大行号右对齐，便于视觉对齐）。
   *
   * @param lines 窗口内的行。
   * @param startLine 窗口起始行号（1 起）。
   * @returns 带 `行号→内容` 前缀的文本。
   */
  private static number(lines: readonly string[], startLine: number): string {
    const width = String(startLine + lines.length - 1).length;
    return lines
      .map((line, index) => `${String(startLine + index).padStart(width)}→${line}`)
      .join('\n');
  }
}
