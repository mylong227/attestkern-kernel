
/** 内存外溢选项。 */
export interface MemorySpillOptions {
  /** 总字节上限（缺省 64 MiB；`0`/负数 = 不限制，供测试/长期驻留场景）。 */
  readonly maxBytes?: number | undefined;
}
