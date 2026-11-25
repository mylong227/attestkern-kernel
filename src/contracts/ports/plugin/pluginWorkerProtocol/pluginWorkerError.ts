import type { PluginWorkerErrorCode } from "../pluginWorkerProtocol.ts";

/** 协议错误对象。 */
export interface PluginWorkerError {
  readonly code: PluginWorkerErrorCode;
  readonly message: string;
}
