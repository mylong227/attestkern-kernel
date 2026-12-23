/**
 * LCS 后缀表（行级差分的共享底座）。
 *
 * 2026-11-07 审计 P2：`UnifiedDiff` 与 `TextThreeWayMerge` 各写了一份同形 LCS 动态规划
 * （连下标推进方向与比较算子都一样）。收敛到一处后，规模上限与退化口径也只有一份。
 */
export class LcsTable {
  /** 默认单元格上限（2M ≈ 8 MB Uint32；超出退化为整体替换以免平方级开销拖垮回合）。 */
  public static readonly DEFAULT_MAX_CELLS = 2_000_000;

  // 私有构造器：纯静态类禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 构造 LCS 后缀表（`table[i*width+j]` = a[i..] 与 b[j..] 的 LCS 长度）。
   * @param a 旧序列。
   * @param b 新序列。
   * @param maxCells 单元格上限（`(a+1)*(b+1)` 超过即返回 undefined，交由调用方退化）。
   * @returns 后缀表；规模超限时为 undefined。
   */
  public static build(
    a: readonly string[],
    b: readonly string[],
    maxCells: number = LcsTable.DEFAULT_MAX_CELLS,
  ): Uint32Array | undefined {
    const width = b.length + 1;
    if ((a.length + 1) * width > maxCells) {
      return undefined;
    }
    const table = new Uint32Array((a.length + 1) * width);
    for (let i = a.length - 1; i >= 0; i -= 1) {
      for (let j = b.length - 1; j >= 0; j -= 1) {
        const left = a[i];
        const right = b[j];
        table[i * width + j] =
          left === right
            ? (table[(i + 1) * width + (j + 1)] ?? 0) + 1
            : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + (j + 1)] ?? 0);
      }
    }
    return table;
  }
}
