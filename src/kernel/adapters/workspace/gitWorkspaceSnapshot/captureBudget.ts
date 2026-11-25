
/** 捕获预算（跨文件累计）。 */
export interface CaptureBudget {
  readonly maxFileBytes: number;
  readonly maxTotalBytes: number;
  usedBytes: number;
}
