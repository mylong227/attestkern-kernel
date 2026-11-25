
/** LSP 代码导航限额（`limits.lsp`）。 */
export interface LspLimits {
  /** 单次 LSP 请求的等待超时（毫秒）。 */
  readonly requestTimeoutMs: number;
  /** 等待 `publishDiagnostics` 推送的超时（毫秒）。 */
  readonly diagnosticsTimeoutMs: number;
}
