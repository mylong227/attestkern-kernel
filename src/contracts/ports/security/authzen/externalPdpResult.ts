/**
 * 外部 PDP（OPA / Cedar）原始裁决的最小可归一形态。
 *
 * 由宿主适配器把引擎原生响应映射到此类型；内核不内置任何策略语言，
 * 只消费这个归一后的判别联合，统一转成 AuthZEN 响应（fail-closed）。
 */
export type ExternalPdpResult =
  | { readonly engine: 'opa'; readonly allow: boolean | undefined; readonly defined: boolean }
  | { readonly engine: 'cedar'; readonly effect: 'allow' | 'deny' | undefined; readonly hadError: boolean };
