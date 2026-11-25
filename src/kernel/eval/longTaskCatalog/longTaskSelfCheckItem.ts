
/** 自检单任务结果。 */
export interface LongTaskSelfCheckItem {
  /** 任务 id。 */
  readonly id: string;
  /** 参考解是否通过验证器。 */
  readonly ok: boolean;
  /** 失败原因（通过时为 `ok`）。 */
  readonly detail: string;
}
