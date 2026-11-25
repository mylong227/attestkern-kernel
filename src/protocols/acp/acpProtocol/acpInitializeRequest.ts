import type { AcpClientCapabilities } from "./acpClientCapabilities.ts";
import type { AcpImplementation } from "./acpImplementation.ts";

/** initialize 请求。 */
export interface AcpInitializeRequest {
  /** Client 支持的最新协议主版本。 */
  readonly protocolVersion: number;
  /** Client 能力。 */
  readonly clientCapabilities?: AcpClientCapabilities | undefined;
  /** Client 实现信息。 */
  readonly clientInfo?: AcpImplementation | undefined;
}
