import type { AttestRuntime } from "../../../contracts/ports/composition/attestRuntime.ts";
import type { AttestKernelInput } from '../attestKernelTypes/attestKernelInput.ts';
import type { StartedResources } from "./startedResources.ts";

/** MCP 服务端发布入参。 */
export interface McpServeStartInput {
  readonly runtime: AttestRuntime;
  readonly workspaceRoot: string;
  readonly mcpServe: AttestKernelInput['mcpServe'];
  readonly release: StartedResources;
}
