import type { ToolPort } from '../../../../contracts/ports/tool/tool/toolPort.ts';
import { type SdkServerInfo } from "../sdkMcpServerAdapter.ts";

/** SDK 服务端工厂（测试注入假实现以验证「走 SDK / 回落」两条路径）。 */
export type SdkMcpServerFactory = (
  tools: ToolPort,
  info: SdkServerInfo,
  sessionId?: string,
) => Promise<void>;
