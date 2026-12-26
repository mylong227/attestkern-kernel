/**
 * 行级**三方合并**（diff3）：`base + ours + theirs` → 干净结果或冲突区间。
 *
 * ## 为什么需要它（本轮数学调研的直接落地）
 *
 * 锚点替换只能回答「`old_string` 还在不在」；它处理不了「双方都基于同一份 base 做了
 * **不同位置**的完整改写」。三方合并的数学形态是：
 *
 * 1. 分别求 `base → ours`、`base → theirs` 的行级编辑脚本（LCS 差分）；
 * 2. 按 base 区间合并两组编辑：**区间不相交 ⇒ 两个改动可交换**，直接叠加；
 * 3. 区间相交且两侧结果不同 ⇒ **冲突**（不猜、不覆盖）。
 *
 * 本实现是**行级 + 冲突片段字符级细化**、确定性、无第三方依赖；行级冲突里若双方改的是
 * 同一行的不同字符区间，会再用 `TextCharacterMerge` 尝试一次（仍冲突才拒绝）。超过规模
 * 上限时返回 `too-large`，调用方退回「拒绝并重读」的保守路径——**绝不为了合并而把大文件
 * 整读两遍**。
 *
 * @maturity L2 — 真实实现 LCS 差分 + 区间合并；与 GNU diff3 的边界排序未做逐例对照
 * @maturityEvidence tests/unit/textThreeWayMerge.test.ts
 */
import { LcsTable } from '../../../../../foundation/lcsTable.ts';
import { TextCharacterMerge } from './textCharacterMerge.ts';
import { MergeEdits } from './mergeEdits.ts';
import type { MergeOverlap } from './mergeOverlap.ts';
import type { TextMergeConflict } from './textMergeConflict.ts';
import type { TextMergeResult } from './textMergeResult.ts';

/** 三方合并器（无状态）。 */
export class TextThreeWayMerge {
  /** 差分矩阵最大单元数（超出即放弃合并，避免 3000×3000 的矩阵把内存打满）。 */
  private static readonly MAX_CELLS = LcsTable.DEFAULT_MAX_CELLS;

  /** 一次最多报告多少个冲突区间（多到一定程度重读比逐条看更快）。 */
  private static readonly MAX_CONFLICTS = 8;

  /** 冲突片段最多回显多少字符。 */
  private static readonly MAX_SNIPPET_CHARS = 600;

  /**
   * 三方合并。
   * @param base 共同祖先全文。
   * @param ours 我方全文。
   * @param theirs 对方（磁盘最新）全文。
   * @returns 干净结果或冲突/超限原因。
   */
  public static merge(base: string, ours: string, theirs: string): TextMergeResult {
    if (ours === theirs) return { ok: true, content: ours };
    if (base === ours) return { ok: true, content: theirs };
    if (base === theirs) return { ok: true, content: ours };
    // 行尾归一（2026-10-30 研究 EDIT_CONCURRENCY_RESEARCH 的必修项）：行切分用 `\n`，CRLF 的 `\r`
    // 留在行内容里；两侧都动了同一区域时会走字符级细化，而字符级 LCS 把 `\r` 当可丢弃差异匹配掉
    // ⇒ 整个文件被静默改写成 LF（探针 F/F2 实测）。
    // 口径刻意保守：只有 base 的行尾**统一**、且某一侧也**统一**为另一种风格时才归一（视为"非编辑"），
    // 结果沿用 base 的风格；base 本身混行尾 ⇒ 一律不动（宁可冲突，也不替用户改写形状）。
    const baseEol = TextThreeWayMerge.eolOf(base);
    let oursText = ours;
    let theirsText = theirs;
    // 2026-12-12 CR5：`eolOf` 现在区分「完全无换行」的 `none`。此前把单行无末尾换行的文本
    // 判成 `crlf`（bareLf===0），于是 LF 风格的一侧被当成「另一种风格」整体改写成 CRLF——
    // 干净合并在单行 base 上会静默写坏内容（version/env/一行配置是常态）并回报成功。
    if (baseEol === 'crlf' || baseEol === 'lf') {
      if (TextThreeWayMerge.eolOf(oursText) === (baseEol === 'crlf' ? 'lf' : 'crlf')) {
        oursText = TextThreeWayMerge.withEol(oursText, baseEol);
      }
      if (TextThreeWayMerge.eolOf(theirsText) === (baseEol === 'crlf' ? 'lf' : 'crlf')) {
        theirsText = TextThreeWayMerge.withEol(theirsText, baseEol);
      }
    }
    const baseLines = TextThreeWayMerge.linesOf(base);
    const oursLines = TextThreeWayMerge.linesOf(oursText);
    const theirsLines = TextThreeWayMerge.linesOf(theirsText);
    const conflicts: TextMergeConflict[] = [];
    const edits = new MergeEdits(baseLines, oursLines, theirsLines);
    const merged = edits.merge(TextThreeWayMerge.MAX_CELLS, overlap =>
      TextThreeWayMerge.resolveOverlap(baseLines, overlap, conflicts));
    if (conflicts.length > 0) return { ok: false, reason: 'conflict', conflicts };
    if (merged === undefined) return { ok: false, reason: 'too-large', conflicts: [] };
    return { ok: true, content: merged.join('\n') };
  }

  /**
   * 判定文本的行尾风格（只认「整份统一」）。
   * @param text 文本
   * @returns `crlf`（只有 \r\n）/ `lf`（只有裸 \n）/ `mixed`（两者都有）/
   *          `none`（一个换行都没有，**没有**风格可供继承——单行文本）
   */
  private static eolOf(text: string): 'crlf' | 'lf' | 'mixed' | 'none' {
    const crlf = (text.match(/\r\n/gu) ?? []).length;
    const bareLf = (text.match(/(?<!\r)\n/gu) ?? []).length;
    if (crlf === 0 && bareLf === 0) return 'none';
    if (bareLf === 0) return 'crlf';
    if (crlf === 0) return 'lf';
    return 'mixed';
  }

  /**
   * 把文本统一成指定行尾。
   * @param text 文本
   * @param style 目标风格
   * @returns 归一后的文本
   */
  private static withEol(text: string, style: 'crlf' | 'lf'): string {
    const unix = text.replace(/\r\n/gu, '\n');
    return style === 'crlf' ? unix.replace(/\n/gu, '\r\n') : unix;
  }

  /**
   * 按行切分（保留末尾换行语义：`"a\n"` → `["a",""]`，join 后仍是 `"a\n"`）。
   * @param text 文本。
   * @returns 行数组。
   */
  private static linesOf(text: string): string[] {
    return text.split('\n');
  }

  /** 行内容相同时只应用一次。其余重叠交给字符级合并，保留有界的冲突摘要。 */
  private static resolveOverlap(
    base: readonly string[],
    overlap: MergeOverlap,
    conflicts: TextMergeConflict[],
  ): readonly string[] | undefined {
    const { start, end, ours, theirs } = overlap;
    const oursText = ours.join('\n');
    const theirsText = theirs.join('\n');
    if (oursText === theirsText) return ours;
    const refined = TextCharacterMerge.merge(base.slice(start, end).join('\n'), oursText, theirsText);
    if (refined.ok) return refined.content.split('\n');
    conflicts.push({
      baseStart: start,
      baseEnd: end,
      ours: TextThreeWayMerge.snippet(ours),
      theirs: TextThreeWayMerge.snippet(theirs),
    });
    // 调用方只返回冲突清单。达到上限后无需继续计算其余片段。
    return conflicts.length === TextThreeWayMerge.MAX_CONFLICTS ? undefined : [];
  }

  /**
   * 生成冲突片段（有界）。
   * @param lines 行。
   * @returns 可读片段。
   */
  private static snippet(lines: readonly string[]): string {
    const text = lines.join('\n');
    return text.length <= TextThreeWayMerge.MAX_SNIPPET_CHARS
      ? text
      : `${text.slice(0, TextThreeWayMerge.MAX_SNIPPET_CHARS)}…`;
  }
}
