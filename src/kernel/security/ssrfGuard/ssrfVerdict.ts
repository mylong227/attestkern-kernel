
/** SSRF 拦截原因。 */
export type SsrfVerdict =
  { readonly blocked: false } | { readonly blocked: true; readonly reason: string };
