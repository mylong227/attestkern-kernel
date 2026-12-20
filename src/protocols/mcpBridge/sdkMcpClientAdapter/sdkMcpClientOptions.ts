import type { McpCtaContextPort } from '../../../contracts/ports/mcp/mcpCtaContextPort.ts';
import type { HostFacade } from '../../../contracts/ports/host/hostFacade.ts';

/** 客户端适配器选项。 */
export interface SdkMcpClientOptions {
  /** 对外上报的客户端名（协议握手用）。 */
  readonly clientName: string;
  /** 对外上报的客户端版本。 */
  readonly clientVersion: string;
  /** 每个请求的超时（毫秒；缺省由 SDK 决定，当前为 60s）。 */
  readonly timeoutMs?: number | undefined;
  /**
   * CTA 请求级上下文端口（阶段3步骤3.4-c3-e）：`callTool` 据此绑定信封，SDK 的 fetch 回调读取并加头。
   * 由组合根经连接器注入；缺省 undefined 时适配走 no-op 直连（无信封，行为不变）。
   */
  readonly ctaContext?: McpCtaContextPort | undefined;
  /**
   * 宿主能力门面（阶段3步骤3.4-c3-g）：日志 / 恢复现场 / 挂起请求经此注入。
   * 组合根注入；缺省 undefined 时日志 no-op、恢复现场 no-op（独立客户端语义）。
   */
  readonly host?: HostFacade | undefined;
}
