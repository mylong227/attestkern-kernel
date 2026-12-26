/**
 * 字符级三方合并（行级 diff3 在同一行冲突时的**细化**）。
 *
 * 行级合并把"同一行"当成一个不可分单元；但真实冲突常常是：
 *
 * ```text
 * base:   const value = 1;
 * ours:   const value = 2;        // 改数字
 * theirs: const value = 1; // note  // 同一行加注释
 * ```
 *
 * 两者改的是同一行的**不同字符区间**，字符级 LCS 后区间不相交 ⇒ 可以合并。
 * 本类只负责"冲突片段"的细化，不替代行级合并；字符区间相交时保持冲突。
 *
 * 规模：按 Unicode 码点计；超过 `MAX_CELLS` 直接放弃，回落到行级冲突。
 *
 * @maturity L2 — 真实实现字符级 LCS + 区间合并；未做 Unicode 组合字符的 grapheme 对齐
 * @maturityEvidence tests/unit/textCharacterMerge.test.ts
 */
import { MergeEdits } from './mergeEdits.ts';
import type { CharacterMergeResult } from './characterMergeResult.ts';

/** 字符级三方合并器（无状态）。 */
export class TextCharacterMerge {
  /** 字符级 LCS 矩阵最大单元数（超过即放弃，避免长行把内存打满）。 */
  private static readonly MAX_CELLS = 400_000;

  /**
   * 合并同一冲突片段的字符级改动。
   * @param base 共同祖先片段。
   * @param ours 我方片段。
   * @param theirs 对方片段。
   * @returns 干净结果或 `ok:false`（调用方保持行级冲突）。
   */
  public static merge(base: string, ours: string, theirs: string): CharacterMergeResult {
    if (ours === theirs) return { ok: true, content: ours };
    if (base === ours) return { ok: true, content: theirs };
    if (base === theirs) return { ok: true, content: ours };
    // 与原生实现一致，两个不同版本在同一字符区间都有编辑时保留冲突。
    const edits = new MergeEdits([...base], [...ours], [...theirs]);
    const units = edits.merge(TextCharacterMerge.MAX_CELLS, () => undefined);
    return units === undefined ? { ok: false, content: '' } : { ok: true, content: units.join('') };
  }
}
