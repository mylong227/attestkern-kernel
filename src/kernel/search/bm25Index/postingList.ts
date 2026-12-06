
/**
 * 单个词项的倒排表（2026-10-23 内存压缩）。
 *
 * 原实现用两个 `number[]`（ids/tfs）存 posting：1.7M 个 posting 条目在 V8 里约 66 MB。
 * 改成**一个 packed number 数组**（`docId * 2^20 + tf`）后，每项 1 个 SMI/HeapNumber，
 * 且不再有每词项两个 typed array 的 ArrayBuffer 开销；`setDocument` 仍按 docId 升序
 * splice，增量语义不变。
 */
export class PostingList {
  /** 打包掩码（tf 上限 2^20-1；BM25 文档内词频不可能接近百万）。 */
  private static readonly TF_MASK = (1 << 20) - 1;

  /** 打包值（`docId * 2^20 + tf`，按 docId 升序）。 */
  private readonly values: number[];

  /**
   * @param docId 首篇文档。
   * @param tf 首篇词频。
   */
  public constructor(docId: number, tf: number) {
    this.values = [PostingList.pack(docId, tf)];
  }

  /** 有效条目数。
   * @returns 条目数。
   */
  public get length(): number {
    return this.values.length;
  }

  /** 取第 i 个 docId。
   * @param index 下标（0..length-1）。
   * @returns docId。
   */
  public idAt(index: number): number {
    /* v8 ignore next */
    return Math.floor((this.values[index] ?? 0) / (PostingList.TF_MASK + 1));
  }

  /** 取第 i 个词频。
   * @param index 下标。
   * @returns 词频。
   */
  public tfAt(index: number): number {
    /* v8 ignore next */
    return (this.values[index] ?? 0) & PostingList.TF_MASK;
  }

  /** 按 docId 升序插入一条 posting。
   * @param docId 文档 id。
   * @param tf 词频。
   * @returns 无返回值。
   */
  public insert(docId: number, tf: number): void {
    const at = this.lowerBound(docId);
    this.values.splice(at, 0, PostingList.pack(docId, tf));
  }

  /** 删除指定 docId（不存在则无操作）。
   * @param docId 文档 id。
   * @returns 无返回值。
   */
  public remove(docId: number): void {
    const at = this.lowerBound(docId);
    if (this.idAt(at) === docId) this.values.splice(at, 1);
  }

  /** 二分求首个 ≥ docId 的位置。
   * @param docId 目标 docId。
   * @returns 下标。
   */
  private lowerBound(docId: number): number {
    let lo = 0;
    let hi = this.values.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.idAt(mid) < docId) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    return lo;
  }

  /** 打包 docId + tf。
   * @param docId 文档 id。
   * @param tf 词频。
   * @returns 打包值。
   */
  private static pack(docId: number, tf: number): number {
    return docId * (PostingList.TF_MASK + 1) + Math.min(tf, PostingList.TF_MASK);
  }
}
