/**
 * 协议过渡入口（`@attestkern/kernel/protocols`）。
 * MCP 任务和恢复接口优先从 `@attestkern/kernel/mcp` 导入。
 * A2A 协议和名片验证优先从 `@attestkern/kernel/embed` 导入。
 */
export { ACP_ERROR_AUTH_REQUIRED, ACP_ERROR_INTERNAL, ACP_ERROR_INVALID_PARAMS, ACP_ERROR_INVALID_REQUEST,
  ACP_ERROR_METHOD_NOT_FOUND, ACP_METHOD_AUTHENTICATE, ACP_METHOD_ELICITATION_CREATE, ACP_METHOD_INITIALIZE,
  ACP_METHOD_LOGOUT, ACP_METHOD_REQUEST_PERMISSION, ACP_METHOD_SESSION_CANCEL, ACP_METHOD_SESSION_CLOSE,
  ACP_METHOD_SESSION_LIST, ACP_METHOD_SESSION_LOAD, ACP_METHOD_SESSION_NEW, ACP_METHOD_SESSION_PROMPT,
  ACP_METHOD_SESSION_RESUME, ACP_METHOD_SESSION_UPDATE, ACP_PERMISSION_MODES, ACP_PROTOCOL_VERSION, AcpAuthentication,
  AcpEventMapper, AcpQuestionUplink, AcpRequestError, AcpServer, AcpSessionLifecycle, AcpSessionRegistry,
  AcpStdioTransport, AgentAcpSession } from './protocols/acp/index.ts';
export type { AcpAgentAuthCapabilities, AcpAgentCapabilities, AcpAuthIdentity, AcpAuthMethod, AcpAuthRequest,
  AcpAuthenticator, AcpCancelNotification, AcpClientCapabilities, AcpCloseSessionRequest, AcpContentBlock,
  AcpElicitationAction, AcpElicitationRequest, AcpElicitationResponse, AcpImplementation, AcpInitializeRequest,
  AcpInitializeResponse, AcpListSessionsRequest, AcpListSessionsResponse, AcpLoadSessionRequest, AcpMcpServer,
  AcpNewSessionRequest, AcpPermissionMode, AcpPermissionOption, AcpPermissionOutcome, AcpPermissionRequest,
  AcpPermissionResponse, AcpPlanEntry, AcpPromptRequest, AcpPromptResponse, AcpResumeSessionRequest, AcpRunResult,
  AcpServerOptions, AcpSessionCapabilities, AcpSessionFactory, AcpSessionInfo, AcpSessionLifecycleOptions,
  AcpSessionOptions, AcpSessionResponse, AcpSessionRuntime, AcpSessionState, AcpSessionUpdate, AcpStopReason,
  AcpToolCallContent, AcpToolCallStatus, AcpToolCallUpdate, AcpToolKind, AcpTransport } from './protocols/acp/index.ts';
export { McpApprovalInputHandler } from './protocols/mcp/mcpApprovalInputHandler.ts';
export type { McpApprovalInputHandlerOptions } from './protocols/mcp/mcpApprovalInputHandler.ts';
export { McpAskUserInputHandler, type McpAskUserInputHandlerOptions } from './protocols/mcp/mcpAskUserInputHandler.ts';
export { McpAuthFlow, type McpAuthFlowOptions } from './protocols/mcp/mcpAuthFlow.ts';
export { McpCompositeInputHandler } from './protocols/mcp/mcpCompositeInputHandler.ts';
export { McpConnector, type McpConnection, type McpConnectorOptions } from './protocols/mcp/mcpConnector.ts';
export { McpGateway } from './protocols/mcp/mcpGateway.ts';
export type { McpBridgeResult, McpGatewayOptions, McpServerConfig } from './protocols/mcp/mcpGateway.ts';
export { McpHttpServer } from './protocols/mcp/mcpHttpServer.ts';
export type { McpHttpListenAddress, McpHttpServerConfig, McpHttpServerOptions } from './protocols/mcp/mcpHttpServer.ts';
export { McpMrtrResumeBridge } from './protocols/mcp/mcpMrtrResumeBridge.ts';
export { McpProtocol, mcpProtocol } from './protocols/mcp/mcpProtocol.ts';
export type { McpCacheableResult, McpCallToolResult, McpCapabilities, McpClientCapabilities, McpInitializeResult,
  McpInputRequestSpec, McpInputRequests, McpInputRequiredResult, McpInputResponses, McpInputSchema, McpPromptDescriptor,
  McpResourceContent, McpResourceDescriptor, McpResourceTemplate, McpServerInfo, McpSkillDescriptor,
  McpSubscriptionFilter, McpTextContent, McpToolDescriptor } from './protocols/mcp/mcpProtocol.ts';
export { McpServer, type McpServerOptions, type PromptPort, type ResourcePort } from './protocols/mcp/mcpServer.ts';
export { McpSseResponseTransport } from './protocols/mcp/mcpSseResponseTransport.ts';
export type { McpSseFrame, McpSseWriter } from './protocols/mcp/mcpSseResponseTransport.ts';
export { McpStatelessClient, type McpStatelessClientOptions, type McpSubscription,
  type McpSubscriptionHandlers } from './protocols/mcp/mcpStatelessClient.ts';
export { McpStdioTransport } from './protocols/mcp/mcpStdioTransport.ts';
export type { McpStdioHandle, McpStdioServerOptions } from './protocols/mcp/mcpStdioTransport.ts';
export { McpTaskLoop, type McpTaskLoopOptions } from './protocols/mcp/mcpTaskLoop.ts';
export { McpToolMapper, mcpToolMapper } from './protocols/mcp/mcpToolMapper.ts';
export { A2aProtocol } from './protocols/a2a/a2aProtocol.ts';
export type { A2aAgentCard } from './contracts/ports/a2aAgentCard.ts';
export { A2aCardVerifier } from './protocols/a2a/a2aCardVerifier.ts';
export { A2aHttpServer } from './protocols/a2a/a2aHttpServer.ts';
export type { A2aServerOptions } from './contracts/ports/a2aServerOptions.ts';
export type { A2aTask } from './contracts/ports/a2aTask.ts';
