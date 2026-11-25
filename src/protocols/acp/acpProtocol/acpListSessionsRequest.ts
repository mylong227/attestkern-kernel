
/** session/list 请求（cwd 可选过滤；本端不做游标分页）。 */
export interface AcpListSessionsRequest {
  /** 只返回该 cwd 的会话（必须是绝对路径）。 */
  readonly cwd?: string | undefined;
  /** 游标（本端不实现分页，接受但忽略）。 */
  readonly cursor?: string | undefined;
}
