
/** 存储选项。 */
export interface WorkflowMemoryStoreOptions {
  /** 最多保留条数（默认 100）。 */
  readonly maxEntries?: number;
  /** 可注入时钟。 */
  readonly now?: (() => Date) | undefined;
  /** 可注入路径。 */
  readonly path?: string | undefined;
}
