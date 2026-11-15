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

/** 压缩触发信号证据（alpha.21 持久化面）：触发判定的四类信号随游标落盘（shadow，不改时机）。 */
export interface CompactionSignalEvidence {
  /** 估算 token / 生效预算。 */
  readonly budgetRatio: number;
  /** user 消息条数（轮数下界）。 */
  readonly turns: number;
  /** 工具消息字符数 / 全部消息字符数。 */
  readonly toolResultShare: number;
  /** 重复（工具 + 目标）调用数 / 总调用数。 */
  readonly repetitionRate: number;
  /** 组合规则（参考实现）是否建议触发。 */
  readonly combinedWouldTrigger: boolean;
}

/**
 * 压缩状态（V2 游标）：已被摘要覆盖的前缀长度 + 前缀指纹。持久化后可跨步复用摘要。
 *
 * alpha.21 起可选携带 `audit` / `signals`：压缩发生时的 shadow 证据随游标写入事件日志，
 * 供上下文面板如实呈现（缺省字段 = 旧游标 / 降级路径，不伪造）。
 */
export interface CompactionState {
  /** 原始投影消息序列中被摘要覆盖的消息数（前缀长度）。 */
  readonly compactedUpTo: number;
  /** 前缀指纹（djb2），用于校验投影前缀未漂移。 */
  readonly headHash: string;
  /** 摘要文本。 */
  readonly summary: string;
  /** 状态审计证据（可选；旧游标没有）。 */
  readonly audit?: CompactionAuditEvidence | undefined;
  /** 触发信号证据（可选；旧游标没有）。 */
  readonly signals?: CompactionSignalEvidence | undefined;
}
