import type { PluginStackHandle } from "../../../contracts/ports/plugin/pluginStack.ts";
import type { AttestKernelMcpHandle, AttestKernelWorkbenchHandle } from "../attestKernelTypes.ts";

/** 启动失败时要回收的已获资源（未获得的传 undefined）。 */
export interface StartedResources {
  readonly mcp?: AttestKernelMcpHandle | undefined;
  readonly workbench?: AttestKernelWorkbenchHandle | undefined;
  readonly pluginStack?: PluginStackHandle | undefined;
}
