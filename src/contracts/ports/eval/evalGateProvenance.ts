/** 评测可复现元数据：公开集与 held-out 私有集只登记摘要，不把私有内容带进仓库。 */
export interface EvalGateProvenance {
  readonly baselineModel: string;
  readonly candidateModel: string;
  readonly harness: string;
  readonly containerDigest: string;
  readonly seed: number;
  readonly publicDatasetDigest: string;
  readonly heldOutDatasetDigest: string;
  readonly budgetUsd: number;
  readonly candidateCostUsd: number;
  readonly maxP95WallMs: number;
  readonly p95WallMs: number;
}
