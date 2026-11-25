/**
 * Agent Client Protocol（ACP）v1 数据模型与常量。
 *
 * ACP 由编辑器（Zed / JetBrains 等）作为 **Client**、编码 agent 作为 **Agent**，
 * 通过 **JSON-RPC 2.0 over stdio** 通信。本文件只放协议面（方法名、错误码、结构类型），
 * 不依赖任何运行时实现；服务端装配见 `AcpServer`。
 *
 * 规范：https://agentclientprotocol.com/protocol/v1/（协议版本为单个整数 `1`）。
 */

/** 本端支持的 ACP 协议主版本（v1）。 */
export const ACP_PROTOCOL_VERSION = 1;

/** initialize：连接建立后协商版本 / 能力 / 认证方式。 */
export const ACP_METHOD_INITIALIZE = 'initialize';
/** authenticate：用 initialize 通告的认证方式完成认证。 */
export const ACP_METHOD_AUTHENTICATE = 'authenticate';
/** logout：清除当前连接与活跃会话上的认证身份。 */
export const ACP_METHOD_LOGOUT = 'logout';
/** session/new：创建新会话。 */
export const ACP_METHOD_SESSION_NEW = 'session/new';
/** session/load：加载既有会话并回放历史。 */
export const ACP_METHOD_SESSION_LOAD = 'session/load';
/** session/list：列出当前连接内的活跃会话（只读）。 */
export const ACP_METHOD_SESSION_LIST = 'session/list';
/** session/resume：复用既有会话继续 prompt（不回放历史）。 */
export const ACP_METHOD_SESSION_RESUME = 'session/resume';
/** session/close：关闭活跃会话、取消在跑回合并释放资源（幂等）。 */
export const ACP_METHOD_SESSION_CLOSE = 'session/close';
/** session/prompt：在会话内跑一轮用户提示。 */
export const ACP_METHOD_SESSION_PROMPT = 'session/prompt';
/** session/cancel：取消正在进行的回合（通知，无响应）。 */
export const ACP_METHOD_SESSION_CANCEL = 'session/cancel';
/** session/update：Agent → Client 的流式会话更新（通知）。 */
export const ACP_METHOD_SESSION_UPDATE = 'session/update';
/** session/request_permission：Agent → Client 的权限请求（带 id 的请求）。 */
export const ACP_METHOD_REQUEST_PERMISSION = 'session/request_permission';
/** elicitation/create：Agent → Client 的结构化提问（ACP v1 稳定原语，带 id 的请求）。 */
export const ACP_METHOD_ELICITATION_CREATE = 'elicitation/create';

/** 未认证 / 认证失败（`requireAuth` 开启或 `authenticate` 拒绝时使用）。 */
export const ACP_ERROR_AUTH_REQUIRED = -32000;
/** 非法请求。 */
export const ACP_ERROR_INVALID_REQUEST = -32600;
/** 未知方法。 */
export const ACP_ERROR_METHOD_NOT_FOUND = -32601;
/** 非法参数（会话不存在 / prompt 为空 / cwd 非绝对路径等）。 */
export const ACP_ERROR_INVALID_PARAMS = -32602;
/** 服务端内部错误。 */
export const ACP_ERROR_INTERNAL = -32603;
import type { AcpPermissionMode } from "./acpProtocol/acpPermissionMode.ts";
export type { AcpAgentAuthCapabilities } from "./acpProtocol/acpAgentAuthCapabilities.ts";
export type { AcpAgentCapabilities } from "./acpProtocol/acpAgentCapabilities.ts";
export type { AcpAudioBlock } from "./acpProtocol/acpAudioBlock.ts";
export type { AcpAuthIdentity } from "./acpProtocol/acpAuthIdentity.ts";
export type { AcpAuthMethod } from "./acpProtocol/acpAuthMethod.ts";
export type { AcpAuthRequest } from "./acpProtocol/acpAuthRequest.ts";
export type { AcpCancelNotification } from "./acpProtocol/acpCancelNotification.ts";
export type { AcpClientCapabilities } from "./acpProtocol/acpClientCapabilities.ts";
export type { AcpCloseSessionRequest } from "./acpProtocol/acpCloseSessionRequest.ts";
export type { AcpContentBlock } from "./acpProtocol/acpContentBlock.ts";
export type { AcpElicitationAction } from "./acpProtocol/acpElicitationAction.ts";
export type { AcpElicitationRequest } from "./acpProtocol/acpElicitationRequest.ts";
export type { AcpElicitationResponse } from "./acpProtocol/acpElicitationResponse.ts";
export type { AcpImageBlock } from "./acpProtocol/acpImageBlock.ts";
export type { AcpImplementation } from "./acpProtocol/acpImplementation.ts";
export type { AcpInitializeRequest } from "./acpProtocol/acpInitializeRequest.ts";
export type { AcpInitializeResponse } from "./acpProtocol/acpInitializeResponse.ts";
export type { AcpListSessionsRequest } from "./acpProtocol/acpListSessionsRequest.ts";
export type { AcpListSessionsResponse } from "./acpProtocol/acpListSessionsResponse.ts";
export type { AcpLoadSessionRequest } from "./acpProtocol/acpLoadSessionRequest.ts";
export type { AcpMcpServer } from "./acpProtocol/acpMcpServer.ts";
export type { AcpMessageChunkUpdate } from "./acpProtocol/acpMessageChunkUpdate.ts";
export type { AcpNewSessionRequest } from "./acpProtocol/acpNewSessionRequest.ts";
export type { AcpPermissionMode } from "./acpProtocol/acpPermissionMode.ts";
export type { AcpPermissionOption } from "./acpProtocol/acpPermissionOption.ts";
export type { AcpPermissionOptionKind } from "./acpProtocol/acpPermissionOptionKind.ts";
export type { AcpPermissionOutcome } from "./acpProtocol/acpPermissionOutcome.ts";
export type { AcpPermissionRequest } from "./acpProtocol/acpPermissionRequest.ts";
export type { AcpPermissionResponse } from "./acpProtocol/acpPermissionResponse.ts";
export type { AcpPlanEntry } from "./acpProtocol/acpPlanEntry.ts";
export type { AcpPlanEntryStatus } from "./acpProtocol/acpPlanEntryStatus.ts";
export type { AcpPlanUpdate } from "./acpProtocol/acpPlanUpdate.ts";
export type { AcpPromptRequest } from "./acpProtocol/acpPromptRequest.ts";
export type { AcpPromptResponse } from "./acpProtocol/acpPromptResponse.ts";
export type { AcpResourceBlock } from "./acpProtocol/acpResourceBlock.ts";
export type { AcpResourceLinkBlock } from "./acpProtocol/acpResourceLinkBlock.ts";
export type { AcpResumeSessionRequest } from "./acpProtocol/acpResumeSessionRequest.ts";
export type { AcpSessionCapabilities } from "./acpProtocol/acpSessionCapabilities.ts";
export type { AcpSessionInfo } from "./acpProtocol/acpSessionInfo.ts";
export type { AcpSessionResponse } from "./acpProtocol/acpSessionResponse.ts";
export type { AcpSessionUpdate } from "./acpProtocol/acpSessionUpdate.ts";
export type { AcpStopReason } from "./acpProtocol/acpStopReason.ts";
export type { AcpTextBlock } from "./acpProtocol/acpTextBlock.ts";
export type { AcpToolCallContent } from "./acpProtocol/acpToolCallContent.ts";
export type { AcpToolCallStartUpdate } from "./acpProtocol/acpToolCallStartUpdate.ts";
export type { AcpToolCallStatus } from "./acpProtocol/acpToolCallStatus.ts";
export type { AcpToolCallUpdate } from "./acpProtocol/acpToolCallUpdate.ts";
export type { AcpToolCallUpdateUpdate } from "./acpProtocol/acpToolCallUpdateUpdate.ts";
export type { AcpToolKind } from "./acpProtocol/acpToolKind.ts";

/** 权限策略白名单（CLI 取值 fail-closed 校验的唯一来源）。 */
export const ACP_PERMISSION_MODES: readonly AcpPermissionMode[] = ['client', 'auto'];

/** 判断值是否为普通对象。 */
export const isAcpRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
