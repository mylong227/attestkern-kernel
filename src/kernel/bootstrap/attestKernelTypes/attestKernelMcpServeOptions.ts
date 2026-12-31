
/** MCP **服务端**发布选项（让外部 MCP 客户端调本内核；缺省关闭）。 */
export interface AttestKernelMcpServeOptions extends Pick<
  import('../../../contracts/ports/mcp/mcpServerOptions.ts').McpServerOptions,
  'resources' | 'prompts' | 'inputRequired' | 'completions' | 'toolContent'
> {
  readonly authorize?: import('../../../contracts/ports/security/httpOperationAuthorizer.ts').HttpOperationAuthorizer | undefined;
  /** 绑定地址（缺省 `127.0.0.1`；非回环绑定必须给 token，fail-closed）。 */
  readonly host?: string | undefined;
  /** 端口（缺省 0 = 内核分配）。 */
  readonly port?: number | undefined;
  /** 端点路径（缺省 `/mcp`；必须以 `/` 开头）。 */
  readonly path?: string | undefined;
  /** Bearer 令牌（非空时所有请求都要求；非回环绑定必须非空）。 */
  readonly token?: string | undefined;
  /** CORS origin（缺省仅回环回显）。 */
  readonly corsOrigin?: string | undefined;
  /** 请求体上限（字节，缺省 1 MiB）。 */
  readonly bodyLimitBytes?: number | undefined;
  /** 读请求体超时（毫秒，缺省 10 s）。 */
  readonly readTimeoutMs?: number | undefined;
}
