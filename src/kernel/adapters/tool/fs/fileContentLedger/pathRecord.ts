
/** 单路径账本记录。 */
export interface PathRecord {
  /** 全局最新已知版本（写入推进；读取不推进）。 */
  known: string;
  /** 会话 id → 该会话最近一次观察/写入的版本。 */
  readonly versions: Map<string, string>;
}
