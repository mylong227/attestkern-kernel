
/** 一次完整性检查结果。 */
export interface McpToolIntegrityResult {
  /** 是否允许继续使用（首次见到的清单也允许）。 */
  readonly ok: boolean;
  /** 是否与上次看到的清单不同。 */
  readonly changed: boolean;
  /** 上次指纹（首次为 undefined）。 */
  readonly previous: string | undefined;
  /** 本次指纹。 */
  readonly current: string;
  /** 变化明细（仅在 changed 时给出）。 */
  readonly changedTools: readonly string[];
}
