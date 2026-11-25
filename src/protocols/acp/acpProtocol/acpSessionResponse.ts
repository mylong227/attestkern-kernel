
/** session/new / load 响应。 */
export interface AcpSessionResponse {
  /** 会话唯一 id。 */
  readonly sessionId?: string;
  /** 可选的会话配置（本端不提供）。 */
  readonly configOptions?: readonly unknown[] | null;
}
