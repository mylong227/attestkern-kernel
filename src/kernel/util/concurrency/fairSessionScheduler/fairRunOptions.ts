
/** 等待选项。 */
export interface FairRunOptions {
  /** 取消信号（排队中被取消即拒绝；已在执行时由任务自行观察同一信号）。 */
  readonly signal?: AbortSignal | undefined;
  /** 最长排队毫秒数（缺省不超时；执行时间不在此限内）。 */
  readonly timeoutMs?: number | undefined;
}
