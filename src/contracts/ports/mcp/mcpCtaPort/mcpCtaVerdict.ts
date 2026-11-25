
/** CTA 校验结论。 */
export interface McpCtaVerdict {
  readonly ok: boolean;
  /** 失败时的机器可读码（如 `EXPIRED` / `SIGNATURE_INVALID` / `TAINTED_WITHOUT_STEP_UP`）。 */
  readonly code?: string | undefined;
}
