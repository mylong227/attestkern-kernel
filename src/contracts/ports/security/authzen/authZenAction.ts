/** AuthZEN 请求中的动作（PEP 要做什么）。 */
export interface AuthZenAction {
  /** 动作名（如 `tool:invoke` / `file:write` / `memory:read`）。 */
  readonly name: string;
  /** 动作参数（仅放判定所需的安全投影，不放原始密钥或大段提示词）。 */
  readonly attributes?: Readonly<Record<string, string | number | boolean | readonly string[]>> | undefined;
}
