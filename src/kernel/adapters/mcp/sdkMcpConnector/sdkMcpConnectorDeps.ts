import type { Transport } from "@modelcontextprotocol/client";
import type { StdioServerParameters } from "@modelcontextprotocol/client/stdio";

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
}
