/** 会话 trace 查询。过滤条件只供此请求使用。 */
export interface TraceReadRequest {
  /** 目标会话 id。空串由宿主决定是否使用最近会话。 */
  readonly session: string;
  /** 返回条数上限（缺省 20；实现侧钳到 [1, 500]）。 */
  readonly limit?: number | undefined;
  /** 事件类别过滤（缺省不过滤，即 recent 语义）。 */
  readonly kind?: string | undefined;
}
