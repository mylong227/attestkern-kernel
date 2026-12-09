/** A2A v1.0 AgentCard（JWS 承载体的 payload 面；与 a2a-protocol.org v1.0 对齐的最小子集）。 */
export interface A2aAgentCard {
  /** 卡协议版本（应为 '1.0'）。 */
  readonly protocolVersion: string;
  /** 代理名。 */
  readonly name: string;
  /** 服务端点 URL。 */
  readonly url: string;
  /** 能力声明（streaming / pushNotifications 的最小子集）。 */
  readonly capabilities: { readonly streaming?: boolean; readonly pushNotifications?: boolean };
  /** 缺省输入输出模式（如 'text'）。 */
  readonly defaultInputModes: readonly string[];
  readonly defaultOutputModes: readonly string[];
}
