
/** session/list 返回的一条会话元数据。 */
export interface AcpSessionInfo {
  /** 会话唯一 id。 */
  readonly sessionId: string;
  /** 工作目录（绝对路径）。 */
  readonly cwd: string;
  /** 人类可读标题（本端取首轮 prompt 的首行，最多 80 字符）。 */
  readonly title?: string | undefined;
  /** 最近活动时间（ISO 8601）。 */
  readonly updatedAt?: string | undefined;
}
