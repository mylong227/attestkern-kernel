
/** 单次交互式执行结果（不抛异常，状态显式回传）。 */
export interface InteractiveRunOutcome {
  /** 退出码（被信号终止时为 `null`）。 */
  readonly exitCode: number | null;
  /** 终止信号（未因信号终止时为 `null`）。 */
  readonly signal: string | null;
  /** 是否因超时被终止。 */
  readonly timedOut: boolean;
}
