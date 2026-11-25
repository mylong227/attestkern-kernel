import type { OmniHarnessRuntime } from "../../../contracts/ports/composition/omniHarnessRuntime.ts";
import type { OmniKernelMcpOptions } from "../omniKernelTypes.ts";
import type { StartedResources } from "./startedResources.ts";

/** MCP 客户端启动入参。 */
export interface McpClientStartInput {
  readonly runtime: OmniHarnessRuntime;
  readonly options: OmniKernelMcpOptions | undefined;
  readonly release: StartedResources;
}
