
/** 单个候选补丁的评估结果（未跑测试前）。 */
export interface Candidate {
  /** 候选序号（0 起，对应模型入参顺序）。 */
  readonly index: number;
  /** 原始 diff。 */
  readonly patch: string;
  /** 目标相对路径 → 应用后内容。 */
  readonly outputs: ReadonlyMap<string, string>;
  /** 目标相对路径 → 应用前内容（不存在时为 undefined）。 */
  readonly originals: ReadonlyMap<string, string | undefined>;
  /** 语义体量（新增/删除字符数近似；用于同分时选小改动）。 */
  readonly size: number;
}
