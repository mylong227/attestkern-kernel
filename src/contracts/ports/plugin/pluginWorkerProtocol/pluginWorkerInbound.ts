import type { PluginWorkerCapabilityRequest } from "./pluginWorkerCapabilityRequest.ts";
import type { PluginWorkerEvent } from "./pluginWorkerEvent.ts";
import type { PluginWorkerResponse } from "./pluginWorkerResponse.ts";

/** Worker 发出的任一条消息。 */
export type PluginWorkerInbound =
  PluginWorkerResponse | PluginWorkerEvent | PluginWorkerCapabilityRequest;
