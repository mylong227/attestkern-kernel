
/** LZW 解码结果。 */
export interface GifLzwResult {
  /** 调色板索引（长度恒等于期望像素数；码流提前结束时尾部为 0）。 */
  readonly indices: Uint8Array;
  /** 码流是否**完整**（读到结束码且恰好填满期望像素数）——不完整必须由调用方如实上报。 */
  readonly complete: boolean;
}
