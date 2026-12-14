
/** 追加选项。 */
export interface DurableAppendOptions {
  /** 新文件权限位（缺省 0600；Win32 上为 no-op，ACL 语义由平台决定）。 */
  readonly mode?: number | undefined;
  /** 是否在每行追加后执行 fsync；账本与审计日志保持缺省 true。 */
  readonly flush?: boolean | undefined;
}
