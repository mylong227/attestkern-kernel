import type { Transport } from "@modelcontextprotocol/client";
import type { StdioServerParameters } from "@modelcontextprotocol/client/stdio";
import type { McpCtaContextPort } from "../../../contracts/ports/mcp/mcpCtaContextPort.ts";
import type { HostFacade } from "../../../contracts/ports/host/hostFacade.ts";

/**
 * 传输工厂注入缝（**可选**，缺省一律用官方 SDK 传输，缺省行为逐字不变）。
 *
 * 存在理由：本连接器的两条真实路径（stdio 的 `command` 校验 / 远端 HTTP→SSE 回落）若不注入，
 * 判据只能靠**起真子进程或发真网络请求**才可断言——那等于没有判据。注入后"缺 command 必须拒绝"、
 * "远端失败必须回落 SSE 且如实记录"、"握手失败必须关闭底层传输（不泄漏）"都能在进程内证伪。
 */
export interface SdkMcpConnectorDeps {
  /** stdio 传输工厂（缺省 `new StdioClientTransport(parameters)`）。 */
  readonly createStdioTransport?: ((parameters: StdioServerParameters) => Transport) | undefined;
  /** Streamable HTTP 传输工厂（缺省 `new StreamableHTTPClientTransport(target)`）。 */
  readonly createStreamableHttpTransport?:
    ((target: URL, headers?: Record<string, string>) => Transport) | undefined;
  /** SSE 传输工厂（缺省 `new SSEClientTransport(target)`）。 */
  readonly createSseTransport?:
    ((target: URL, headers?: Record<string, string>) => Transport) | undefined;
  /**
   * CTA 请求上下文端口（阶段3步骤3.4-c3-e）：组合根注入真实 AsyncLocalStorage 实现，
   * 供远端传输的 fetch 回调加 `mcp-ctx-isolation` 头、并传给适配器 `callTool` 绑定信封。
   * 缺省 undefined 时走 no-op 直连（无信封，行为不变）。
   */
  readonly ctaContext?: McpCtaContextPort | undefined;
  /**
   * 宿主能力门面（阶段3步骤3.4-c3-g）：日志 / 环境 / 网关鉴权头经此注入。
   * 组合根注入；缺省 undefined 时日志 no-op、鉴权头走 env 默认（独立连接语义）。
   */
  readonly host?: HostFacade | undefined;
}
