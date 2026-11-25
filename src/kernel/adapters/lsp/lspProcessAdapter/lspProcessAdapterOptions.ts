
/** 适配器可选项。 */
export interface LspProcessAdapterOptions {
  /** 等待 `publishDiagnostics` 的毫秒数（默认取 `limits.lsp.diagnosticsTimeoutMs`，出厂 5000）。 */
  readonly diagnosticsTimeoutMs?: number;
  /** 单次请求的等待超时（透传给 `LspJsonRpcConnection`；默认取 `limits.lsp.requestTimeoutMs`）。 */
  readonly requestTimeoutMs?: number;
}
