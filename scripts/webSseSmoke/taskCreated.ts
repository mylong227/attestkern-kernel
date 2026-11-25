
/** POST /api/tasks 载荷。 */
export interface TaskCreated {
  /** 新会话 id（`sess-web-` 前缀）。 */
  sessionId: string;
}
