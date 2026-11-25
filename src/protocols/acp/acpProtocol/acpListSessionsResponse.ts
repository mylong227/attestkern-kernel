import type { AcpSessionInfo } from "./acpSessionInfo.ts";

/** session/list 响应。 */
export interface AcpListSessionsResponse {
  /** 会话元数据（按最近活动时间倒序）。 */
  readonly sessions: readonly AcpSessionInfo[];
  /** 下一页游标（等于本页最后一条 sessionId；无更多页时缺省）。 */
  readonly nextCursor?: string | undefined;
}
