import type { AttestRuntime } from "../../../contracts/ports/composition/attestRuntime.ts";
import type { AttestKernelMcpOptions } from '../attestKernelTypes/attestKernelMcpOptions.ts';
import type { StartedResources } from "./startedResources.ts";

/** MCP 客户端启动入参。 */
export interface McpClientStartInput {
  readonly runtime: AttestRuntime;
  readonly options: AttestKernelMcpOptions | undefined;
  readonly release: StartedResources;
}
