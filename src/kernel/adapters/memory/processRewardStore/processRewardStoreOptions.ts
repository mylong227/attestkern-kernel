
/** 存储选项。 */
export interface ProcessRewardStoreOptions {
  /** 最多保留样本数（默认 500）。 */
  readonly maxEntries?: number;
  /** 可注入文件路径（缺省 `<workspace>/.omniharness/step-rewards.jsonl`）。 */
  readonly path?: string | undefined;
}
