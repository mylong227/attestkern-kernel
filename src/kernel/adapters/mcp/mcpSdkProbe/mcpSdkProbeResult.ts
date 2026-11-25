import type { McpSdkModuleResult } from "./mcpSdkModuleResult.ts";

/** SDK 可用性探测结果。 */
export interface McpSdkProbeResult {
  /** 是否可用（全部必需模块可实载）。 */
  readonly available: boolean;
  /** 解析到的服务端包版本；不可用（未安装）时 undefined。 */
  readonly version?: string | undefined;
  /** SDK 的 `LATEST_PROTOCOL_VERSION`（实际对外服务的协议版本；读不到时 undefined）。 */
  readonly protocolVersion?: string | undefined;
  /** SDK 声明支持的全部协议版本（读不到时 undefined）。 */
  readonly supportedProtocolVersions?: readonly string[] | undefined;
  /** SDK 是否原生支持 2026-07-28（`mcp serve` 据此决定是否走 SDK 路径）。 */
  readonly supports20260728?: boolean | undefined;
  /** 不可用原因（人类可读短句）；可用时为 undefined。 */
  readonly reason?: string | undefined;
  /** 逐模块装载明细（可用时也给出，便于日志核对版本形态）。 */
  readonly modules: readonly McpSdkModuleResult[];
}
