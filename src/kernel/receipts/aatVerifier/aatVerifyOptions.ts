
/** 离线复核选项。 */
export interface AatVerifyOptions {
  /** 为 true 时缺 principal 报 `PRINCIPAL_MISSING`（AAT -07 起为必填）。 */
  readonly requirePrincipal?: boolean | undefined;
}
