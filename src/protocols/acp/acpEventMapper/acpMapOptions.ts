
/** 映射选项。 */
export interface AcpMapOptions {
  /** 是否为 session/load 的历史回放（回放时才发 user_message_chunk）。 */
  readonly replay?: boolean;
}
