import type { PluginWorkerToolRegistration } from "../../../../contracts/ports/plugin/pluginWorkerProtocol.ts";

/** 工具注册回调（父进程据此把工具挂到自己的 ToolPort）。 */
export type PluginWorkerToolRegistrar = (
  registration: PluginWorkerToolRegistration,
) => void | Promise<void>;
