
/** 长任务失败模式拆解。 */
export interface LongTaskFailureBreakdown {
  /** 总运行次数。 */
  readonly runs: number;
  /** 失败运行次数（ok=false）。 */
  readonly failed: number;
  /** 超时次数。 */
  readonly timedOut: number;
  /** 验收命令失败次数。 */
  readonly verifyFailed: number;
  /** 缺失 expectedFiles 的次数。 */
  readonly missingFiles: number;
  /** 非零退出码次数。 */
  readonly nonzeroExit: number;
}
