
/**
 * 压缩状态审计证据（alpha.21 持久化面）：压缩时 `CompactionStateAudit` 的结论随游标落盘，
 * 面板无需重算即可显示「摘要是否保住关键状态」。shadow 语义不变——只留证，不改压缩产物。
 */
export interface CompactionAuditEvidence {
  /** 四类关键状态是否全部在场。 */
  readonly ok: boolean;
  /** 缺失项（可读描述，封顶由审计器决定）。 */
  readonly missing: readonly string[];
  /** 各类被核对的状态条数。 */
  readonly checked: {
    readonly editedFiles: number;
    readonly commands: number;
    readonly openTodos: number;
  };
}
