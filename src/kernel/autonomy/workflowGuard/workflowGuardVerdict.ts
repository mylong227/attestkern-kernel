
/** 条件裁决结果。 */
export interface WorkflowGuardVerdict {
  /** 条件是否成立（成立才执行本步）。 */
  readonly run: boolean;
  /** 不成立时的可读原因（写进步骤结果与运行日志，供事后审计）。 */
  readonly reason: string;
}
