
/** 载荷档位计划：前 `fullTier` 个文件给完整大纲，紧随 `nameTier` 个给「路径 + 命中符号名」。 */
export interface RepoMapPayloadPlan {
  /** 完整符号大纲档的文件个数。 */
  readonly fullTier: number;
  /** 「路径 + 命中符号名」档的文件个数（排在 `fullTier` 之后）。 */
  readonly nameTier: number;
}
