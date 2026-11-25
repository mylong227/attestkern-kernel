
/** RFC 3161 锚定选项。 */
export interface Rfc3161AnchorOptions {
  /** TSA 端点 URL（如内部 TSA）。未配置 ⇒ 锚定器恒返回空（如实）。 */
  readonly tsaUrl?: string | undefined;
  /** fetch 注入缝（测试注入假 TSA；缺省全局 fetch）。 */
  readonly fetchImpl?: typeof fetch | undefined;
  /** 请求超时毫秒（缺省 10_000）。 */
  readonly timeoutMs?: number | undefined;
}
