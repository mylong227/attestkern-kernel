
/** 审计结果：`missing` 为空即通过（shadow 语义：只上报，不改行为）。 */
export interface CompactionStateAuditResult {
  /** 四类关键状态是否全部在场。 */
  readonly ok: boolean;
  /** 缺失项（可读描述，封顶 8 条）。 */
  readonly missing: readonly string[];
  /** 各类被核对的状态条数（用于判断「审计是否真有输入」）。 */
  readonly checked: {
    readonly editedFiles: number;
    readonly commands: number;
    readonly openTodos: number;
  };
}
