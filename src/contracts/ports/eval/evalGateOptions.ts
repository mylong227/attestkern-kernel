/** 评测发布门禁的可调阈值（默认值走内核常量，门禁脚本可显式覆盖）。 */
export interface EvalGateOptions {
  /** 显著性水平（缺省 0.05）。 */
  readonly alpha?: number;
  /** 配对样本充足阈值（缺省 20）。 */
  readonly minimumN?: number;
  /** 计算 pass^k 的重复次数（缺省 5）。 */
  readonly k?: number;
  /** 容许的非显著回退幅度（缺省 0.02；超过则判 conditional）。 */
  readonly tolerance?: number;
  /** 分层 bootstrap 固定种子（缺省内核常量；可复算）。 */
  readonly seed?: number | undefined;
}
