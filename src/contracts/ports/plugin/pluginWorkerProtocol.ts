/**
 * Plugin Worker 协议 v1（ADR-0012）。
 *
 * 只声明跨进程的**纯数据契约**；不引入任何实现或第三方依赖，保证 ports 纯度。
 * 传输为 NDJSON：一行一个 JSON 对象，单帧上限由 Supervisor 执行。
 */

/** 协议版本（不匹配即拒绝，不做隐式兼容）。 */
export const PLUGIN_WORKER_PROTOCOL_VERSION = 1;
export type { PluginWorkerErrorCode } from "./pluginWorkerProtocol/pluginWorkerErrorCode.ts";

export type { PluginWorkerCapabilityCall } from "./pluginWorkerProtocol/pluginWorkerCapabilityCall.ts";
export type { PluginWorkerCapabilityRequest } from "./pluginWorkerProtocol/pluginWorkerCapabilityRequest.ts";
export type { PluginWorkerCapabilityResponse } from "./pluginWorkerProtocol/pluginWorkerCapabilityResponse.ts";
export type { PluginWorkerError } from "./pluginWorkerProtocol/pluginWorkerError.ts";
export type { PluginWorkerEvent } from "./pluginWorkerProtocol/pluginWorkerEvent.ts";
export type { PluginWorkerHello } from "./pluginWorkerProtocol/pluginWorkerHello.ts";
export type { PluginWorkerInbound } from "./pluginWorkerProtocol/pluginWorkerInbound.ts";
export type { PluginWorkerReady } from "./pluginWorkerProtocol/pluginWorkerReady.ts";
export type { PluginWorkerRequest } from "./pluginWorkerProtocol/pluginWorkerRequest.ts";
export type { PluginWorkerResponse } from "./pluginWorkerProtocol/pluginWorkerResponse.ts";
export type { PluginWorkerToolInvoke } from "./pluginWorkerProtocol/pluginWorkerToolInvoke.ts";
export type { PluginWorkerToolRegistration } from "./pluginWorkerProtocol/pluginWorkerToolRegistration.ts";
export type { PluginWorkerToolResult } from "./pluginWorkerProtocol/pluginWorkerToolResult.ts";
