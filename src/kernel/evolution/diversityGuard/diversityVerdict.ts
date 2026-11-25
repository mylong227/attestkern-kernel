
/** 准入结果。 */
export interface DiversityVerdict<T> {
  /** 准入的候选（按输入顺序，同指纹保留首份直到配额用尽）。 */
  readonly admitted: readonly T[];
  /** 被拒的候选（Echo 副本超配额）。 */
  readonly rejected: readonly T[];
  /** 准入后种群的去重率。 */
  readonly distinctRatio: number;
  /** 是否触发塌缩告警（distinctRatio < minDistinctRatio；默认下限=构造下界，须收紧阈值才可触发）。 */
  readonly collapsed: boolean;
}
