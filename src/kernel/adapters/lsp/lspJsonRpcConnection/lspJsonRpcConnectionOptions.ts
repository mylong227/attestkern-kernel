
/** 构造参数：外部命令、启动参数，以及「服务器 → 客户端请求」的应答器与通知订阅。 */
export interface LspJsonRpcConnectionOptions {
  /** 可执行文件（如 node 或 typescript-language-server）。 */
  readonly command: string;
  /** 启动参数。 */
  readonly args: readonly string[];
  /** 应答服务器发起的请求（如 client/registerCapability）；默认回 `{}`。 */
  readonly answerServerRequest?: (method: string) => unknown;
  /**
   * 订阅服务器推送的通知（如 `textDocument/publishDiagnostics`）。
   * 未配置时通知仍照旧被忽略（零行为变更）。
   */
  readonly onNotification?: (method: string, params: unknown) => void;
  /** 请求超时毫秒数；默认取 `limits.lsp.requestTimeoutMs`（出厂 15000）。 */
  readonly requestTimeoutMs?: number;
}
