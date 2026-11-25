
/** 追加选项。 */
export interface DurableAppendOptions {
  /** 新文件权限位（缺省 0600；Win32 上为 no-op，ACL 语义由平台决定）。 */
  readonly mode?: number | undefined;
}
