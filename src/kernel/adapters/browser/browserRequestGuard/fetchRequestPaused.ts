
/** `Fetch.requestPaused` 事件参数（只取本类需要的字段）。 */
export interface FetchRequestPaused {
  readonly requestId?: unknown;
  readonly request?: { readonly url?: unknown };
  readonly resourceType?: unknown;
}
