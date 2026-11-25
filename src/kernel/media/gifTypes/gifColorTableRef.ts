
/** 颜色表引用（`GifColorTable` 的最小只读面，避免类型循环）。 */
export interface GifColorTableRef {
  /** 颜色数。 */
  readonly size: number;
  /**
   * 把某个调色板索引写成 RGBA 四字节。
   *
   * @param target 目标像素缓冲（RGBA）。
   * @param offset 写入起点（字节偏移）。
   * @param index 调色板索引。
   * @returns 无返回值。
   */
  writeRgba(target: Uint8Array, offset: number, index: number): void;
}
