
/** 语料遍历的上限（三个上限共同把索引内存钉死，见 {@link CorpusWalker.walk}）。 */
export interface WalkLimits {
  /** 最多纳入多少文件（缺省 {@link CorpusWalker.MAX_FILES}）。 */
  readonly maxFiles?: number | undefined;
  /** 单文件字节上限，超过即**不入符号地图**（缺省 {@link CorpusWalker.MAX_FILE_BYTES}）。 */
  readonly maxFileBytes?: number | undefined;
  /** 语料总字节预算，超过即截断（缺省 {@link CorpusWalker.MAX_TOTAL_BYTES}）。 */
  readonly maxTotalBytes?: number | undefined;
}
