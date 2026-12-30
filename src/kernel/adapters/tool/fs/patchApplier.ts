import type { Hunk } from "./patchApplier/hunk.ts";
export type { FilePatch } from "./patchApplier/filePatch.ts";
export type { Hunk } from "./patchApplier/hunk.ts";
export type { MultiApplyResult } from "./patchApplier/multiApplyResult.ts";
export type { PatchApplierResult } from "./patchApplier/patchApplierResult.ts";
export type { PatchParseResult } from "./patchApplier/patchParseResult.ts";

import type { FilePatch } from "./patchApplier/filePatch.ts";
import type { PatchParseResult } from "./patchApplier/patchParseResult.ts";
import type { PatchApplierResult } from "./patchApplier/patchApplierResult.ts";
import type { MultiApplyResult } from "./patchApplier/multiApplyResult.ts";
import type { MatchLevel } from "./patchApplier/matchLevel.ts";
import type { ApplyContext } from "./patchApplier/applyContext.ts";
import { UnifiedDiffTargets } from '../../../../foundation/unifiedDiffTargets.ts';

/** 单文件行数上限（防超大文件把 ±偏移搜索拖成线性爆炸）。 */
const SEARCH_WINDOW_LINES = 200;

/** 行号前缀（`  41→` / `41:` / `41|` / `41\t`）。 */
const LINE_NUMBER_PREFIX = /^[ \t]*\d+[→:|\t][ \t]?/;

/**
 * 统一 diff 应用器：解析 + 应用（纯逻辑，失败时不产生任何新内容）。
 */
export class PatchApplier {
  /** 单文件允许显式覆盖，多文件以各自的补丁头为准。 */
  public static targets(files: readonly FilePatch[], explicit: unknown): readonly string[] {
    if (files.length === 1 && typeof explicit === 'string' && explicit !== '') return [explicit];
    return files.every(file => file.targetFile !== '') ? files.map(file => file.targetFile) : [];
  }

  /** 由严到宽的匹配级别顺序。 */
  private static readonly LEVELS: readonly MatchLevel[] = [0, 1, 2];

  /**
   * 应用补丁到**单个**文件（向后兼容入口：多文件补丁时只应用第一段）。
   *
   * @param original 原文件内容。
   * @param patch unified diff 补丁文本。
   * @returns 应用结果：成功附目标文件与新内容；任一 hunk 失败即整体失败且不改动原内容。
   */
  public apply(original: string, patch: string): PatchApplierResult {
    const parsed = this.parse(patch);
    if (!parsed.ok) {
      return { ok: false, error: parsed.error };
    }
    const applied = this.applyHunks(original, parsed.hunks);
    if (!applied.ok) {
      return { ok: false, error: applied.error };
    }
    return { ok: true, targetFile: parsed.targetFile, newContent: applied.content };
  }

  /**
   * 解析补丁的第一段（向后兼容入口，供调用方先校验）。
   *
   * @param patch unified diff 补丁文本。
   * @returns 解析成功附目标文件与 hunk 列表；缺少文件头或有效 hunk 时附错误。
   */
  public parse(
    patch: string,
  ): { ok: true; targetFile: string; hunks: readonly Hunk[] } | { ok: false; error: string } {
    const parsed = this.parseFiles(patch);
    if (!parsed.ok) {
      return { ok: false, error: parsed.error };
    }
    const first = parsed.files[0];
    // parseFiles 成功路径已保证 files 非空；守卫只为类型收口。
    /* v8 ignore next 3 */
    if (first === undefined) {
      return { ok: false, error: `patch 缺少 +++ 目标文件头` };
    }
    return { ok: true, targetFile: first.targetFile, hunks: first.hunks };
  }

  /**
   * 解析补丁的**全部**文件段（多文件补丁的关键修复点）。
   *
   * @param patch unified diff 补丁文本。
   * @returns 解析成功附全部文件段；无 `+++` 头、有文件段无 hunk、或目标为 `/dev/null` 时附错误。
   */
  public parseFiles(patch: string): PatchParseResult {
    const files = this.splitFilePatches(patch);
    if (files.length === 0) {
      return { ok: false, error: `patch 缺少 +++ 目标文件头` };
    }
    for (const file of files) {
      if (file.targetFile === '') {
        return { ok: false, error: `patch 目标为 /dev/null（删除文件）尚未支持，请改用 shell` };
      }
      if (file.hunks.length === 0) {
        return { ok: false, error: `patch 中 ${String(file.targetFile)} 缺少有效 @@ hunk` };
      }
    }
    return { ok: true, files };
  }

  /**
   * 应用到多个文件（`originals` 缺失的路径按空文件处理＝新建）。
   *
   * @param originals 目标路径 → 原内容 的映射（调用方负责读盘与路径校验）。
   * @param patch unified diff 补丁文本。
   * @param overrideTarget 单文件补丁时的目标覆盖（`apply_patch` 的 `path` 参数）。
   *   覆盖必须在这一层做**结构化**替换，而不是在调用方按行前缀改写 `+++` 头——
   *   那样会把 hunk 里的新增行 `++ x`（补丁里正是 `+++ x`）一起改掉。
   * @returns 全部成功时给出每个目标的新内容；任一段失败则整体失败（调用方据此保证不落盘）。
   */
  public applyMany(
    originals: ReadonlyMap<string, string>,
    patch: string,
    overrideTarget?: string,
  ): MultiApplyResult {
    const parsed = this.parseFiles(patch);
    if (!parsed.ok) {
      return { ok: false, error: parsed.error };
    }
    const override = overrideTarget !== undefined && parsed.files.length === 1 ? overrideTarget : undefined;
    const outputs: { targetFile: string; content: string }[] = [];
    for (const file of parsed.files) {
      const targetFile = override ?? file.targetFile;
      const applied = this.applyHunks(originals.get(targetFile) ?? '', file.hunks);
      if (!applied.ok) {
        // applyHunks 的失败结果恒带 error；`??` 只为类型收口。
        /* v8 ignore next 1 */
        return { ok: false, error: `${targetFile}: ${applied.error ?? `应用失败`}` };
      }
      outputs.push({ targetFile, content: applied.content });
    }
    return { ok: true, outputs };
  }

  /**
   * 把补丁文本切成文件段（委托 `UnifiedDiffTargets` 的 hunk 计数状态机）。
   *
   * 2026-12-12 CR4：旧实现按行前缀扫 `+++ `，hunk 里内容行 `++ x`（补丁里就是 `+++ x`）
   * 会被当成新文件头 ⇒ 静默写错目标。现在解析口径与审批/展示侧**同一实现**：
   * 只有 hunk 声明的行数用尽、且 `---`/`+++` 成对出现时才开新文件段。
   *
   * @param patch 补丁文本。
   * @returns 文件段列表（保持补丁内顺序）。
   */
  private splitFilePatches(patch: string): FilePatch[] {
    return UnifiedDiffTargets.filesOf(patch).map((file) => ({
      targetFile: file.targetFile,
      hunks: file.hunks,
    }));
  }

  /**
   * 依次应用一个文件的全部 hunk。
   *
   * @param original 原文件内容。
   * @param hunks 该文件的 hunk 列表。
   * @returns 成功附新内容；失败附可读原因（含行号与已尝试的容错级别）。
   */
  private applyHunks(
    original: string,
    hunks: readonly Hunk[],
  ): { ok: true; content: string } | { ok: false; error: string } {
    // 空文件用空行数组表示：`split('\n')` 的空串元素会让 `@@ -0,0` 新文件补丁多出空行；应用后补回末行换行
    //（unified diff 的每个 `+` 行都带行尾换行，本工具不认 `\ No newline` 标记；否则新建文件没有末行换行）。
    const lines = original === '' ? [] : original.split('\n');
    const context: ApplyContext = { lines, eol: PatchApplier.eolOf(lines) };
    let offset = 0;
    for (const hunk of hunks) {
      const applied = this.applyHunk(context, hunk, offset);
      if (!applied.ok) {
        // applyHunk 的失败结果恒带 error；?? 只为类型收口。
        /* v8 ignore next 1 */
        return { ok: false, error: applied.error ?? `hunk 应用失败` };
      }
      offset = applied.offset;
    }
    if (original === '' && context.lines.length > 0) context.lines.push('');
    return { ok: true, content: context.lines.join('\n') };
  }

  /**
   * 判定文件主流行尾（CRLF 行数过半即 CRLF）。
   *
   * @param lines 文件行数组（`split('\n')` 的结果，CRLF 行尾带 `\r`）。
   * @returns `'\r'`（CRLF）或 `''`（LF）。
   */
  private static eolOf(lines: readonly string[]): string {
    let crlf = 0;
    for (const line of lines) {
      if (line.endsWith('\r')) crlf += 1;
    }
    return crlf * 2 > lines.length ? '\r' : '';
  }

  /**
   * 把补丁行的行尾归一到目标文件的行尾（只动行尾，不动正文）。
   *
   * @param line 补丁 `+` 行去掉前缀后的正文（可能带补丁自身的 `\r`）。
   * @param eol 目标文件行尾（`'\r'` / `''`）。
   * @returns 带目标行尾的正文。
   */
  private static withEol(line: string, eol: string): string {
    // hunk 行在 splitFilePatches 里已剥掉补丁自身的行尾 `\r`（见该处注释），这里只补目标行尾。
    return eol === '\r' ? `${line}\r` : line;
  }

  /**
   * 应用单个 hunk：先按声明的（含累计偏移）位置找，找不到则在 ±窗口内做双向偏移搜索，逐级放宽比较。
   *
   * @param context 文件的当前行数组与行尾风格（行数组原地修改）。
   * @param hunk 待应用的 hunk。
   * @param offset 前序 hunk 累计的行数偏移。
   * @returns 应用结果：成功附累计偏移；上下文无法匹配时失败并附错误。
   */
  private applyHunk(
    context: ApplyContext,
    hunk: Hunk,
    offset: number,
  ): { ok: boolean; offset: number; error?: string } {
    const lines = context.lines;
    const expected = Math.max(0, hunk.oldStart - 1 + offset);
    const oldLines = PatchApplier.oldSideOf(hunk);
    const start = this.findStart(lines, oldLines, expected);
    if (start === undefined) {
      return {
        ok: false,
        offset,
        error:
          `第 ${String(expected + 1)} 行附近上下文不匹配（已尝试 ±${String(SEARCH_WINDOW_LINES)} 行偏移，` +
          `并容忍行尾空白与行号前缀差异）。请先用 read_file 复核目标区域。`,
      };
    }
    const replacement = PatchApplier.buildReplacement(context, hunk, start);
    lines.splice(start, oldLines.length, ...replacement);
    return { ok: true, offset: offset + (replacement.length - oldLines.length) };
  }

  /**
   * 组装替换后的行：**上下文行一律取文件里的真实内容**（而不是补丁里的副本）。
   *
   * 为什么要取真实内容：容错匹配允许上下文行带着行尾空白或 `read_file` 的行号前缀，
   * 若把这些副本原样写回，就等于用「脏副本」覆盖了本来正确的代码——
   * 「容错匹配」会变成「污染写回」。上下文行的语义本就是「这些行不变」，
   * 因此正确做法是把文件里的原行放回去。
   *
   * @param context 当前文件的行数组与行尾风格（行尾决定新增行的 `\r`，见 {@link ApplyContext}）。
   * @param hunk 待应用的 hunk。
   * @param start 已定位的落点（0 起下标）。
   * @returns 替换用的行数组。
   */
  private static buildReplacement(context: ApplyContext, hunk: Hunk, start: number): string[] {
    const replacement: string[] = [];
    let cursor = start;
    for (const line of hunk.lines) {
      const op = line.charAt(0);
      if (op === ' ') {
        // cursor 由 hunk 的旧侧行数约束，命中时必在界内；?? 只为类型收口。
        /* v8 ignore next 1 */
        replacement.push(context.lines[cursor] ?? line.slice(1));
        cursor += 1;
      } else if (op === '-') {
        cursor += 1;
      } else if (op === '+') {
        // 2026-11-11 审计 P2：新增行必须继承文件自身的 CRLF/LF，而不是补丁文本的行尾。
        replacement.push(PatchApplier.withEol(line.slice(1), context.eol));
      }
    }
    return replacement;
  }

  /**
   * 定位 hunk 的落点。
   *
   * 搜索顺序：由严到宽的比较级别（精确 → 行尾容忍 → 行号前缀容忍），
   * 每一级内按「离声明位置最近」优先（先试声明位置，再 ±1、±2 …）。
   *
   * @param lines 当前文件行数组。
   * @param oldLines hunk 的旧侧行（上下文 + 删除）。
   * @param expected 声明位置（0 起下标）。
   * @returns 命中下标；窗口内无命中为 undefined。
   */
  private findStart(
    lines: readonly string[],
    oldLines: readonly string[],
    expected: number,
  ): number | undefined {
    if (oldLines.length === 0) {
      return Math.min(expected, lines.length);
    }
    for (const level of PatchApplier.LEVELS) {
      const hit = this.searchAt(lines, oldLines, expected, level);
      if (hit !== undefined) {
        return hit;
      }
    }
    return undefined;
  }

  /**
   * 在指定比较级别下做双向偏移搜索。
   *
   * @param lines 当前文件行数组。
   * @param oldLines hunk 的旧侧行。
   * @param expected 声明位置（0 起下标）。
   * @param level 比较级别。
   * @returns 命中下标；未命中为 undefined。
   */
  private searchAt(
    lines: readonly string[],
    oldLines: readonly string[],
    expected: number,
    level: MatchLevel,
  ): number | undefined {
    for (let distance = 0; distance <= SEARCH_WINDOW_LINES; distance += 1) {
      const candidates = distance === 0 ? [expected] : [expected - distance, expected + distance];
      for (const start of candidates) {
        if (start < 0 || start + oldLines.length > lines.length) {
          continue;
        }
        if (PatchApplier.matchesAt(lines, oldLines, start, level)) {
          return start;
        }
      }
    }
    return undefined;
  }

  /**
   * 该位置是否整段匹配。
   *
   * @param lines 当前文件行数组。
   * @param oldLines hunk 的旧侧行。
   * @param start 候选起点（0 起）。
   * @param level 比较级别。
   * @returns 全部行在该级别下相等时为 true。
   */
  private static matchesAt(
    lines: readonly string[],
    oldLines: readonly string[],
    start: number,
    level: MatchLevel,
  ): boolean {
    for (let i = 0; i < oldLines.length; i += 1) {
      const wanted = oldLines[i];
      // 循环上界即 oldLines.length；守卫只为类型收口。
      /* v8 ignore next 3 */
      if (wanted === undefined) {
        continue;
      }
      if (!PatchApplier.lineMatches(lines[start + i], wanted, level)) {
        return false;
      }
    }
    return true;
  }

  /**
   * 单行比较（按级别放宽）。
   *
   * @param actual 文件中的实际行。
   * @param wanted hunk 中的期望行。
   * @param level 比较级别。
   * @returns 该级别下相等时为 true。
   */
  private static lineMatches(
    actual: string | undefined,
    wanted: string,
    level: MatchLevel,
  ): boolean {
    if (actual === undefined) {
      return false;
    }
    if (actual === wanted) {
      return true;
    }
    if (level === 0) {
      return false;
    }
    const left = actual.replace(/\s+$/, '');
    const right = wanted.replace(/\s+$/, '');
    if (left === right) {
      return true;
    }
    if (level === 1) {
      return false;
    }
    return PatchApplier.withoutLineNumber(left) === PatchApplier.withoutLineNumber(right);
  }

  /**
   * 剥掉行首的行号前缀（`  41→` / `41:` / `41|`）。
   *
   * @param line 已做行尾归一的行。
   * @returns 无前缀时的原行。
   */
  private static withoutLineNumber(line: string): string {
    return line.replace(LINE_NUMBER_PREFIX, '').replace(/[ \t]+$/, '');
  }

  /**
   * 取 hunk 的旧侧行（上下文 + 删除），剥掉前缀字符。
   *
   * @param hunk 待处理 hunk。
   * @returns 旧侧行数组。
   */
  private static oldSideOf(hunk: Hunk): readonly string[] {
    return hunk.lines.filter(PatchApplier.isContextual).map(PatchApplier.contentOf);
  }

  /**
   * 该行是否属于旧侧（` ` 或 `-`）。
   *
   * @param line hunk 体行。
   * @returns 属旧侧时为 true。
   */
  private static isContextual(line: string): boolean {
    const op = line.charAt(0);
    return op === ' ' || op === '-';
  }

  /**
   * 取 hunk 体行的内容（剥掉首字符前缀）。
   *
   * @param line hunk 体行。
   * @returns 行内容。
   */
  private static contentOf(line: string): string {
    return line.slice(1);
  }
}
