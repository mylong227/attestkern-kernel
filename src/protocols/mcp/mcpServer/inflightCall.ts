/**
 * 一条在途 `tools/call`（2026-12-12 CR5/p25-4）。
 *
 * `owner` 是发起请求的 `_meta.clientInfo` 签名（自述标识，只做进程内取消归属，**不是鉴权**）；
 * `cancelled` 命中后该请求不再回包（MCP/JSON-RPC 取消语义：被取消的请求不得再发响应）。
 */
export interface InflightCall {
  /** 发起方归属签名（`name@version`；未自述为空串）。 */
  readonly owner: string;
  /** 本次调用独立的取消控制器（中止即下传 `ToolContext.signal`）。 */
  readonly controller: AbortController;
  /** 是否已被归属方取消（决定是否跳过响应）。 */
  cancelled: boolean;
}
