import { LcsTable } from '../../../../../foundation/lcsTable.ts';
import type { MergeHunk } from './mergeHunk.ts';
import type { MergeOverlap } from './mergeOverlap.ts';

/** 按共同祖先的位置组合两侧编辑。行和字符共用差分、区间划分及拼接，重叠时由调用方裁决。 */
export class MergeEdits {
  public constructor(
    private readonly base: readonly string[],
    private readonly ours: readonly string[],
    private readonly theirs: readonly string[],
  ) {}

  /** 先检查两张表的上限，再依次构建。超限或任一重叠无法解决时不返回部分结果。 */
  public merge(
    maxCells: number,
    resolve: (overlap: MergeOverlap) => readonly string[] | undefined,
  ): string[] | undefined {
    const cells = (this.base.length + 1) * (Math.max(this.ours.length, this.theirs.length) + 1);
    if (cells > maxCells) return undefined;
    const hunks = this.diff('ours', maxCells).concat(this.diff('theirs', maxCells));
    hunks.sort((a, b) => a.baseStart - b.baseStart || a.baseEnd - b.baseEnd);
    const out: string[] = [];
    let cursor = 0;
    let index = 0;
    while (index < hunks.length) {
      const first = hunks[index]!;
      const start = first.baseStart;
      let end = first.baseEnd;
      let next = index + 1;
      // 同起点的插入排在替换之前。边界相接分开处理，只有同一点的两次插入需要共同裁决。
      while (next < hunks.length) {
        const candidate = hunks[next]!;
        const sameInsertion = start === end && candidate.baseStart === start && candidate.baseEnd === start;
        if (candidate.baseStart >= end && !sameInsertion) break;
        end = Math.max(end, candidate.baseEnd);
        next += 1;
      }
      const group = hunks.slice(index, next);
      const ours = this.apply(group, end, 'ours');
      const theirs = this.apply(group, end, 'theirs');
      const replacement = ours === undefined ? theirs : theirs === undefined ? ours
        : resolve({ start, end, ours, theirs });
      if (replacement === undefined) return undefined;
      // 文件规模可以超过引擎的函数参数个数上限，不能展开为 push 的参数。
      for (const unit of this.base.slice(cursor, start)) out.push(unit);
      for (const unit of replacement) out.push(unit);
      cursor = end;
      index = next;
    }
    for (const unit of this.base.slice(cursor)) out.push(unit);
    return out;
  }

  /** LCS 同长时先删除，与原生实现的编辑顺序一致。 */
  private diff(side: MergeHunk['side'], maxCells: number): MergeHunk[] {
    const base = this.base;
    const other = this[side];
    // merge 已用较长一侧和同一个 maxCells 检查上限。
    const table = LcsTable.build(base, other, maxCells)!;
    const cols = other.length + 1;
    const hunks: MergeHunk[] = [];
    let i = 0;
    let j = 0;
    while (i < base.length || j < other.length) {
      if (i < base.length && j < other.length && base[i] === other[j]) {
        i += 1;
        j += 1;
        continue;
      }
      const baseStart = i;
      const otherStart = j;
      do {
        if (i < base.length && (j >= other.length || table[(i + 1) * cols + j]! >= table[i * cols + j + 1]!)) {
          i += 1;
        } else {
          j += 1;
        }
      } while ((i < base.length || j < other.length) && base[i] !== other[j]);
      hunks.push({ side, baseStart, baseEnd: i, otherStart, otherEnd: j });
    }
    return hunks;
  }

  /** undefined 表示该侧未参与，空数组则是明确删除。 */
  private apply(group: readonly MergeHunk[], end: number, side: MergeHunk['side']): string[] | undefined {
    const out: string[] = [];
    let cursor = group[0]!.baseStart;
    let changed = false;
    for (const edit of group) {
      if (edit.side !== side) continue;
      changed = true;
      for (const unit of this.base.slice(cursor, edit.baseStart)) out.push(unit);
      for (const unit of this[side].slice(edit.otherStart, edit.otherEnd)) out.push(unit);
      cursor = edit.baseEnd;
    }
    if (!changed) return undefined;
    for (const unit of this.base.slice(cursor, end)) out.push(unit);
    return out;
  }
}
