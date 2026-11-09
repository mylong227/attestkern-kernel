/**
 * MCP 服务端 CTA 互操作端口：外部客户端在 `_meta.ctxIsolation` 携带 CTA 信封时，
 * 由宿主校验（签名/有效期/污点级/调用绑定）。内核只做“有端口就调用、失败即拒”的接线。
 */

/** CTA 校验请求。 */
export interface McpCtaRequest {
  readonly attestation: unknown;
  readonly toolName: string;
  readonly arguments: Readonly<Record<string, unknown>>;
}

/** CTA 校验结论。 */
export interface McpCtaVerdict {
  readonly ok: boolean;
  /** 失败时的机器可读码（如 `EXPIRED` / `SIGNATURE_INVALID` / `TAINTED_WITHOUT_STEP_UP`）。 */
  readonly code?: string | undefined;
}

/** CTA 端口：缺省不注入 ⇒ 不检查 `_meta.ctxIsolation`（零行为变更）。 */
export interface McpCtaPort {
  verify(request: McpCtaRequest): McpCtaVerdict;
}
