
/** 重排结果。 */
export interface FileRerankResult {
  /** 重排后的文件 rel 列表（已截断到 fileK）。 */
  readonly files: readonly string[];
  /** 实际生效的头部地板个数（诊断用，便于确认地板口径）。 */
  readonly pinned: number;
}
