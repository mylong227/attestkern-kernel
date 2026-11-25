import type { AcpAgentCapabilities } from "./acpAgentCapabilities.ts";
import type { AcpAuthMethod } from "./acpAuthMethod.ts";
import type { AcpImplementation } from "./acpImplementation.ts";

/** initialize 响应。 */
export interface AcpInitializeResponse {
  /** 生效的协议主版本。 */
  readonly protocolVersion: number;
  /** Agent 能力。 */
  readonly agentCapabilities: AcpAgentCapabilities;
  /** Agent 实现信息。 */
  readonly agentInfo?: AcpImplementation;
  /** 认证方式（未注入认证端口时为空数组）。 */
  readonly authMethods?: readonly AcpAuthMethod[];
}
