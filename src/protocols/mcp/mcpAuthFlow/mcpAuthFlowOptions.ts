import { McpAuthTokenStore } from "../mcpAuthTokenStore.ts";

/** 流程选项。 */
export interface McpAuthFlowOptions {
  /** 授权端点。 */
  readonly authorizeUrl: string;
  /** 令牌端点。 */
  readonly tokenUrl: string;
  /** 客户端标识。 */
  readonly clientId: string;
  /** 受保护资源（RFC 8707，同时作为令牌存储键）。 */
  readonly resource: string;
  /**
   * 记录在案的授权服务器 issuer（RFC 8414；缺省取 authorizeUrl 的 origin）。
   * 回调里的 `iss`（RFC 9207）存在时必须与之逐字相等，否则拒绝兑换授权码。
   */
  readonly issuer?: string | undefined;
  /** 是否要求授权响应必须带 `iss`（缺省 false；开启后缺 iss 即拒绝）。 */
  readonly requireIssuer?: boolean | undefined;
  /** 申请的 scope。 */
  readonly scopes?: readonly string[] | undefined;
  /** 回环端口（缺省 0 = 系统分配）。 */
  readonly port?: number | undefined;
  /** 等待回调超时（毫秒，缺省 5 分钟）。 */
  readonly timeoutMs?: number | undefined;
  /** 授权 URL 回调（CLI 打印/打开浏览器）。 */
  readonly onAuthorizeUrl: (url: string) => void;
  /** 令牌存储（缺省默认路径）。 */
  readonly tokenStore?: McpAuthTokenStore | undefined;
  /** 时钟注入。 */
  readonly now?: number | undefined;
  /** fetch 注入（CIMD / 测试）。 */
  readonly fetchImpl?: typeof fetch | undefined;
}
