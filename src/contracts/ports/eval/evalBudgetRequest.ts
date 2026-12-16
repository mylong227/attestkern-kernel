/** 多模型评测预算准入请求（全部输入均视为不可信）。 */
export interface EvalBudgetRequest {
  /** 目标档位：smoke（日常单模型冒烟）/ release（发布前多模型 k≥5）。 */
  readonly profile: 'smoke' | 'release';
  /** 参与评测的模型 id 列表（release 档要求去重后 ≥2）。 */
  readonly modelIds: readonly string[];
  /** 每任务重复次数（release 档要求 ≥5）。 */
  readonly k: number;
  /** 模型评测凭据是否已获批（外部条件，缺省 false）。 */
  readonly credentialsApproved?: boolean | undefined;
  /** 评测预算是否已获批（外部条件，缺省 false）。 */
  readonly budgetApproved?: boolean | undefined;
  /** 本次评测预估花费（USD，非负有限）。 */
  readonly costUsd: number;
  /** 获批预算上限（USD，非负有限）。 */
  readonly budgetUsd: number;
  /** 公开集摘要（64 位小写 hex）。 */
  readonly publicDatasetDigest: string;
  /** held-out 私有集摘要（只登记摘要，不与公开集相同；64 位小写 hex）。 */
  readonly heldOutDatasetDigest: string;
  /** 容器/镜像摘要（64 位小写 hex，可复现性证据）。 */
  readonly containerDigest: string;
}
