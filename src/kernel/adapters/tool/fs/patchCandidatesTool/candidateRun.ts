
/** 单候选的真实测试结果。 */
export interface CandidateRun {
  /** 候选序号。 */
  readonly index: number;
  /** 测试是否通过。 */
  readonly passed: boolean;
  /** 退出码（超时/信号终止时为 null）。 */
  readonly exitCode: number | null;
  /** 是否超时。 */
  readonly timedOut: boolean;
  /** 人类可读摘要。 */
  readonly note: string;
}
