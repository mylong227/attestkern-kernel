/** 构造选项。 */
export interface WorkspaceSafeFsOptions {
  /** 单次读取硬上限（字节，缺省 64 MiB）。 */
  readonly hardReadCap?: number;
}
