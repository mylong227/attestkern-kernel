
/** 自动升级审批选项。 */
export interface AutoEscalationOptions {
  /** 永不自动提权的危险动作前缀（命中即 abort，fail-closed 友好）。 */
  readonly blockPrefixes?: readonly string[];
}
