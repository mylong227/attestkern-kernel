
/** 存储选项。 */
export interface FailureReflectionStoreOptions {
  /** 最多保留条数（默认 50；超出淘汰最旧）。 */
  readonly maxEntries?: number;
  /** 可注入时钟（测试用）。 */
  readonly now?: (() => Date) | undefined;
  /** 可注入文件路径（缺省 `<workspace>/.omniharness/failure-reflections.jsonl`）。 */
  readonly path?: string | undefined;
}
