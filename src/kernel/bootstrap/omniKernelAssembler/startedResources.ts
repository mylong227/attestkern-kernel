import type { PluginStackHandle } from "../../../contracts/ports/plugin/pluginStack.ts";
import type { OmniKernelMcpHandle,OmniKernelWorkbenchHandle } from "../omniKernelTypes.ts";

/** 启动失败时要回收的已获资源（未获得的传 undefined）。 */
export interface StartedResources {
  readonly mcp?: OmniKernelMcpHandle | undefined;
  readonly workbench?: OmniKernelWorkbenchHandle | undefined;
  readonly pluginStack?: PluginStackHandle | undefined;
}
