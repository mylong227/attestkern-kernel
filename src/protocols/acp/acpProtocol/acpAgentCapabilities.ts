import type { AcpAgentAuthCapabilities } from "./acpAgentAuthCapabilities.ts";
import type { AcpSessionCapabilities } from "./acpSessionCapabilities.ts";

/** Agent 能力。 */
export interface AcpAgentCapabilities {
  /** 是否支持 session/load。 */
  readonly loadSession?: boolean;
  /** prompt 可携带的内容类型。 */
  readonly promptCapabilities?: {
    readonly image?: boolean;
    readonly audio?: boolean;
    readonly embeddedContext?: boolean;
  };
  /** MCP 传输能力（本端暂不连接 Client 提供的 MCP server）。 */
  readonly mcpCapabilities?: { readonly http?: boolean; readonly sse?: boolean };
  /** 会话生命周期能力（list / resume / close）。 */
  readonly sessionCapabilities?: AcpSessionCapabilities;
  /** 认证能力（注入认证端口时声明 logout）。 */
  readonly auth?: AcpAgentAuthCapabilities;
}
