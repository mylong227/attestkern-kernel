import type { OmniHarnessRuntime } from "../../../contracts/ports/composition/omniHarnessRuntime.ts";
import type { OmniKernelInput } from "../omniKernelTypes.ts";
import type { StartedResources } from "./startedResources.ts";

/** MCP 服务端发布入参。 */
export interface McpServeStartInput {
  readonly runtime: OmniHarnessRuntime;
  readonly workspaceRoot: string;
  readonly mcpServe: OmniKernelInput['mcpServe'];
  readonly release: StartedResources;
}
