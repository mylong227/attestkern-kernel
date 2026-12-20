/**
 * 鉴权请求的最小结构面（避免 contracts 依赖 node:http 内建）。
 *
 * 只需 url 与 headers 即可完成令牌校验，实现侧（kernel）用 `IncomingMessage` 结构兼容。
 */
export interface HostAuthRequest {
  readonly url: string | undefined;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
}
